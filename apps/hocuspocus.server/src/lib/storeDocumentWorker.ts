/**
 * Worker-only BullMQ store processor, phase/size observability helpers, and
 * post-commit task drain. Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import { type Job, Worker } from 'bullmq'

import { config } from '../config/env'
import type { Prisma } from '../generated/prisma/client'
import type { DeadLetterJobData, StoreDocumentData } from '../types'
import { toBullMQConnection } from '../types/redis.types'
import { enqueueChangeSummary } from './changeSummaryQueue'
import { fanOutContentChange } from './contentChangeFanout'
import { firstEditOwner } from './documentAccess'
import { mirrorOwnedDocumentAccessBestEffort } from './documentAccessMirror'
import { sendNewDocumentNotification } from './email/newDocumentEmail'
import { captureUnknown } from './instrument'
import { LARGE_DECODE_BYTES, largeDecodeGate, WORKER_LARGE_DECODE_WAIT_MS } from './largeDecodeGate'
import { queueLogger } from './logger'
import {
  documentHeadBytes,
  documentStoreOutcomeTotal,
  recordJobOutcome,
  sizeClass,
  type StoreJobPhase,
  storeJobPhaseSeconds,
  storeJobWaitSeconds
} from './metrics'
import { type PersistOutcome, persistSnapshot, type PersistSnapshotResult } from './persistSnapshot'
import { prisma } from './prisma'
import { DeadLetterQueue, deleteStoreStateKey, readStoreStateBuffer } from './queue'
import { bullmqWorkerConnectionOptions, createRedisConnection, getRedisPublisher } from './redis'
import { withUniqueSlug } from './slug'
import {
  type ExtractedSnapshotProjection,
  extractSnapshotProjection,
  persistSnapshotProjection
} from './snapshotProjection'
import { toUint8ArrayView } from './ydoc'

// Caps inline base64 payload in DLQ entries so sustained failures never OOM Redis.
const DLQ_MAX_INLINE_STATE_BYTES = 512 * 1024
const HEAD_WARN_BYTES = 4 * 1024 * 1024
const HEAD_GROWTH_MIN_BYTES = 1024 * 1024
const HEAD_GROWTH_RATIO = 1.25

type PhaseMs = Partial<Record<StoreJobPhase, number>>
type MemorySample = { rss: number; heapUsed: number; arrayBuffers: number }

interface PersistAndExtractResult {
  persisted: PersistSnapshotResult
  extracted: ExtractedSnapshotProjection | null
  extractMs: number
}

// Upsert document metadata under a caller-chosen slug. Slug-collision retry
// belongs outside the transaction so a P2002 cannot abort it into 25P02.
async function upsertDocumentMetadata(
  tx: Prisma.TransactionClient,
  params: {
    documentId: string
    slug: string
    title: string
    ownerId?: string | null
    email?: string | null
  }
): Promise<string> {
  const row = await tx.documentMetadata.upsert({
    where: { documentId: params.documentId },
    // UPDATE is a no-op; CREATE is the sole no-row backstop so content persists never own metadata.
    update: {},
    create: {
      documentId: params.documentId,
      slug: params.slug,
      title: params.title,
      description: params.title,
      ownerId: params.ownerId,
      email: params.email,
      keywords: ''
    }
  })
  return row.slug
}

const createWorkerConnection = () => {
  const conn = createRedisConnection(bullmqWorkerConnectionOptions)
  const bullmqConn = toBullMQConnection(conn)
  if (!bullmqConn) {
    queueLogger.error('Failed to create Redis connection for BullMQ Worker')
    throw new Error('Redis configuration required for worker operations')
  }
  return bullmqConn
}

async function resolveJobState(data: StoreDocumentData): Promise<Buffer> {
  if (data.stateKey) {
    const buf = await readStoreStateBuffer(data.stateKey)
    if (buf) return buf
  }
  if (data.state) return Buffer.from(data.state, 'base64')
  throw new Error(`Store job state missing or expired (${data.stateKey ?? 'no stateKey'})`)
}

const sampleMemory = (): MemorySample | null => {
  try {
    const { rss, heapUsed, arrayBuffers } = process.memoryUsage()
    return { rss, heapUsed, arrayBuffers }
  } catch {
    return null
  }
}

// Metric/log helpers never throw: throwing post-commit would retry a durable save.
const recordStorePhases = (phaseMs: PhaseMs, incomingBytes: number) => {
  try {
    const size_class = sizeClass(incomingBytes)
    for (const [phase, ms] of Object.entries(phaseMs)) {
      storeJobPhaseSeconds.observe({ phase, size_class }, ms / 1000)
    }
  } catch {
    // Save outranks its phase samples.
  }
}

const recordStoreJobWait = (job: Job<StoreDocumentData>) => {
  try {
    if (job.attemptsStarted !== 1 || !job.processedOn) return
    storeJobWaitSeconds.observe(Math.max(0, job.processedOn - job.timestamp) / 1000)
  } catch {
    // A metric never fails the job it measures.
  }
}

const countOutcome = (outcome: PersistOutcome) => {
  try {
    documentStoreOutcomeTotal.inc({ outcome })
  } catch {
    // Save is durable; only its count is lost.
  }
}

const noteHeadSize = (
  documentId: string,
  version: number,
  bytes: number,
  previousBytes: number,
  extra: Record<string, unknown> = {}
) => {
  try {
    documentHeadBytes.observe(bytes)
    const large = bytes > HEAD_WARN_BYTES
    const growth =
      previousBytes > 0 &&
      bytes >= HEAD_GROWTH_MIN_BYTES &&
      bytes >= previousBytes * HEAD_GROWTH_RATIO
    if (large || growth) {
      queueLogger.warn(
        { documentId, version, bytes, previousBytes, reason: large ? 'large' : 'growth', ...extra },
        'Document head size warning'
      )
    }
  } catch {
    // Save outranks its size sample.
  }
}

const roundMs = (phaseMs: PhaseMs): PhaseMs =>
  Object.fromEntries(Object.entries(phaseMs).map(([k, v]) => [k, Math.round(v * 10) / 10]))

// Track post-commit tasks (content-change fan-out and new-document emails) so
// SIGTERM drains them cleanly before closing queues, Postgres, and Redis.
const pendingPostCommitTasks = new Set<Promise<unknown>>()

const trackPostCommitTask = (
  errorLabel: string,
  documentId: string,
  run: () => Promise<unknown>
): void => {
  const task = Promise.resolve()
    .then(run)
    .catch((err) => {
      queueLogger.error({ err, documentId }, errorLabel)
    })
  pendingPostCommitTasks.add(task)
  void task.finally(() => {
    pendingPostCommitTasks.delete(task)
  })
}

/** Awaits every in-flight post-commit fan-out or new-document notification. */
export const drainPendingPostCommitTasks = async (): Promise<void> => {
  while (pendingPostCommitTasks.size > 0) {
    await Promise.allSettled([...pendingPostCommitTasks])
  }
}

export const createDocumentWorker = () => {
  const redisPublisher = getRedisPublisher()
  const workerConnection = createWorkerConnection()

  const worker = new Worker<StoreDocumentData>(
    'store-documents',
    async (job: Job<StoreDocumentData>) => {
      const { data } = job
      let rawState: Buffer | null = null
      const phaseMs: PhaseMs = {}
      const addPhase = (phase: StoreJobPhase, since: number) => {
        phaseMs[phase] = (phaseMs[phase] ?? 0) + (performance.now() - since)
      }
      let incomingBytes = 0
      const memoryBefore = sampleMemory()
      const extract = (versionData: Uint8Array): ExtractedSnapshotProjection =>
        extractSnapshotProjection({
          documentId: data.documentName,
          versionData,
          logger: queueLogger
        })

      try {
        const startTime = Date.now()
        const context = data.context

        const fetchStarted = performance.now()
        rawState = await resolveJobState(data)
        addPhase('state_fetch', fetchStarted)
        let incoming: Uint8Array | null = toUint8ArrayView(rawState)
        incomingBytes = incoming.byteLength

        const baseSlug = context.slug || data.documentName

        const runPersistAndExtract = async (): Promise<PersistAndExtractResult> => {
          const persisted = await withUniqueSlug(baseSlug, (candidateSlug) =>
            persistSnapshot(prisma, {
              documentId: data.documentName,
              incoming: incoming!,
              commitMessage: data.commitMessage || '',
              trigger: data.trigger ?? null,
              triggeredBy: data.triggeredBy ?? null,
              contributors: data.contributors ?? [],
              forced: Boolean(context.versionForceKey),
              skipUnchanged: config.docStore.skipUnchanged,
              addPhase,
              onFirstSave: (tx) =>
                upsertDocumentMetadata(tx, {
                  documentId: data.documentName,
                  slug: candidateSlug,
                  title: baseSlug,
                  ...firstEditOwner(context.user)
                })
            })
          )
          // Release raw state immediately after commit so projection decode does not pin two copies.
          rawState = null
          incoming = null

          const shouldExtractNow =
            persisted.outcome !== 'unchanged' &&
            (incomingBytes >= LARGE_DECODE_BYTES ||
              persisted.versionData.byteLength < LARGE_DECODE_BYTES)
          if (!shouldExtractNow) {
            return { persisted, extracted: null, extractMs: 0 }
          }
          const extractStarted = performance.now()
          const extracted = extract(persisted.versionData)
          return { persisted, extracted, extractMs: performance.now() - extractStarted }
        }

        const gatedStore = await largeDecodeGate.runAsync(
          {
            bytes: incomingBytes,
            route: 'worker-store',
            priority: 'high',
            waitMs: WORKER_LARGE_DECODE_WAIT_MS
          },
          runPersistAndExtract
        )
        let persistedResult: PersistAndExtractResult
        if (gatedStore.ok) {
          persistedResult = gatedStore.value
        } else {
          // Fail-open: never DLQ a durable user save over decode-gate contention.
          queueLogger.error(
            { documentId: data.documentName, incomingBytes, jobId: job.id },
            'Large decode gate busy for worker-store; failing open to persist save'
          )
          persistedResult = await runPersistAndExtract()
        }

        const { persisted, extractMs } = persistedResult
        let { extracted } = persistedResult
        const { outcome, version, versionData, previousBytes, createdSlug } = persisted

        countOutcome(outcome)

        if (data.stateKey) deleteStoreStateKey(data.stateKey)

        // Fire-and-forget: save is committed and claim-check key deleted.
        const publishSaved = () => {
          redisPublisher
            ?.publish(
              `doc:${data.documentName}:saved`,
              JSON.stringify({ documentId: data.documentName, version, timestamp: Date.now() })
            )
            .catch((err) => {
              queueLogger.error(
                { err, documentId: data.documentName },
                'Failed to publish save confirmation'
              )
            })
        }

        const duration = Date.now() - startTime
        if (outcome === 'unchanged') {
          queueLogger.info(
            { jobId: job.id, duration: `${duration}ms`, headVersion: version },
            'Document save unchanged, head kept'
          )
          publishSaved()
          return { success: true, version, unchanged: true }
        }

        queueLogger.info(
          { jobId: job.id, duration: `${duration}ms`, outcome },
          'Document stored successfully'
        )

        let sectionPrintsUnchanged = false
        const cardStarted = performance.now()
        // Growth edge case: incoming < 4 MiB merged onto a >= 4 MiB head.
        if (extracted === null) {
          const gatedProjection = await largeDecodeGate.runSync(
            {
              bytes: versionData.byteLength,
              route: 'worker-projection',
              priority: 'high',
              waitMs: WORKER_LARGE_DECODE_WAIT_MS
            },
            () => extract(versionData)
          )
          if (gatedProjection.ok) {
            extracted = gatedProjection.value
          } else {
            queueLogger.warn(
              { documentId: data.documentName, version, bytes: versionData.byteLength },
              'Skipped snapshot projection: large decode gate busy'
            )
          }
        }
        if (extracted !== null) {
          const projection = await persistSnapshotProjection(
            prisma,
            { documentId: data.documentName, version, extracted },
            queueLogger
          )
          sectionPrintsUnchanged = projection.sectionPrintsUnchanged
        }
        if (extractMs > 0) phaseMs.card = (phaseMs.card ?? 0) + extractMs
        addPhase('card', cardStarted)

        noteHeadSize(data.documentName, version, versionData.byteLength, previousBytes, {
          phaseMs: roundMs(phaseMs),
          stateBytes: incomingBytes,
          memoryBefore,
          memoryAfter: sampleMemory()
        })

        if (persisted.isFirst && createdSlug) {
          const { ownerId } = firstEditOwner(context.user)
          if (ownerId) {
            trackPostCommitTask(
              'Failed to mirror owned document access on first save',
              data.documentName,
              () => mirrorOwnedDocumentAccessBestEffort({ documentId: data.documentName, ownerId })
            )
          }
          const userMeta = context.user?.user_metadata
          trackPostCommitTask(
            'Failed to send new document notification email',
            data.documentName,
            () =>
              sendNewDocumentNotification({
                documentId: data.documentName,
                documentName: context.slug || data.documentName,
                slug: createdSlug,
                creatorEmail: context.user?.email,
                creatorId: context.user?.sub,
                creatorName: userMeta?.full_name || userMeta?.name,
                creatorAvatarUrl:
                  resolveUserAvatarUrl(
                    {
                      id: context.user?.sub,
                      avatarUrl: userMeta?.c_avatar_url ?? userMeta?.avatar_url,
                      avatarUpdatedAt: userMeta?.avatar_updated_at
                    },
                    config.supabase.url
                  ) ?? undefined,
                createdAt: new Date()
              })
          )
        }

        publishSaved()

        // Gate both change-summary enqueue and content-change fan-out on JSONB sectionPrints equality.
        if (!sectionPrintsUnchanged) {
          enqueueChangeSummary({ documentId: data.documentName, version })
          trackPostCommitTask(
            'Failed to fan out content change notification',
            data.documentName,
            () =>
              fanOutContentChange({
                documentId: data.documentName,
                contributors: data.contributors,
                actorId: data.triggeredBy ?? null
              })
          )
        } else {
          queueLogger.debug(
            { documentId: data.documentName, version },
            'Skipped change summary and content-change fan-out: sectionPrints unchanged from prior head'
          )
        }

        return { success: true, version }
      } catch (err) {
        queueLogger.error({ err, jobId: job.id }, 'Error storing data for job')

        // Final attempt -> DLQ (`attemptsMade` counts prior attempts inside processor).
        if (job.attemptsMade + 1 >= (job.opts.attempts || 5)) {
          queueLogger.error({ jobId: job.id }, 'Job exhausted all retries. Moving to DLQ')
          captureUnknown(err)

          let dlqState = data.state
          if (!dlqState) {
            const recoverySource =
              rawState ??
              (data.stateKey ? await readStoreStateBuffer(data.stateKey).catch(() => null) : null)
            if (recoverySource && recoverySource.byteLength <= DLQ_MAX_INLINE_STATE_BYTES) {
              dlqState = recoverySource.toString('base64')
            }
          }

          const dlqData: DeadLetterJobData = {
            ...data,
            state: dlqState,
            originalJobId: job.id ?? undefined,
            failureReason: err instanceof Error ? err.message : 'Unknown error',
            failedAt: new Date().toISOString()
          }
          await DeadLetterQueue.add('failed-document', dlqData)
          if (data.stateKey) deleteStoreStateKey(data.stateKey)
        }

        throw err
      } finally {
        recordStorePhases(phaseMs, incomingBytes)
      }
    },
    {
      connection: workerConnection,
      concurrency: config.bullmq.concurrency,
      limiter: {
        max: config.bullmq.rateLimitMax,
        duration: config.bullmq.rateLimitDuration
      },
      // lockRenewTime must stay below lockDuration/2.
      lockDuration: 120000,
      lockRenewTime: 30000,
      stalledInterval: 60000,
      maxStalledCount: 2
    }
  )

  worker.on('active', (job) => recordStoreJobWait(job))

  worker.on('completed', (job) => {
    recordJobOutcome(worker.name, 'completed', job)
    queueLogger.info({ jobId: job.id }, 'Job completed successfully')
  })

  worker.on('failed', (job, err) => {
    // Only the terminal attempt counts as `failed` and pages; earlier attempts count as `retried`.
    const last = !job || job.attemptsMade >= (job.opts.attempts || 5)
    recordJobOutcome(worker.name, last ? 'failed' : 'retried')
    if (job) queueLogger.error({ jobId: job.id, err }, 'Worker: Job failed')
  })

  worker.on('error', (err) => {
    queueLogger.error({ err }, 'Worker error')
    captureUnknown(err)
  })

  worker.on('stalled', (jobId) => {
    queueLogger.warn({ jobId }, 'Worker: Job stalled')
    recordJobOutcome(worker.name, 'stalled')
  })

  return worker
}
