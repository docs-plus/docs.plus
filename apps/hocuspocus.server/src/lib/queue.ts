import { Job, Queue, Worker } from 'bullmq'

import { config } from '../config/env'
import type { Prisma } from '../generated/prisma/client'
import { refreshCardData } from '../modules/social-card/infra/cardDataWrite'
import type {
  DeadLetterJobData,
  EnqueueStoreDocumentParams,
  StoreDlqDrainResult,
  StoreDocumentData
} from '../types'
import { toBullMQConnection } from '../types/redis.types'
import { enqueueChangeSummary } from './changeSummaryQueue'
import { fanOutContentChange } from './contentChangeFanout'
import { refreshDocumentGridPreview } from './documentGridPreview'
import { sendNewDocumentNotification } from './email/newDocumentEmail'
import { captureUnknown } from './instrument'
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
import { ydocToPmJson } from './nested-flat-migration'
import { firstEditOwner } from './ownerAccess'
import { type PersistOutcome, persistSnapshot } from './persistSnapshot'
import { prisma } from './prisma'
import {
  bullmqConnectionOptions,
  bullmqWorkerConnectionOptions,
  createRedisConnection,
  getRedisPublisher
} from './redis'
import { computeDocumentSectionPrintsOutcome } from './sectionPrints'
import { withUniqueSlug } from './slug'
import { judgeStoreDlqEntry } from './storeDlqDisposition'
import { toUint8ArrayView } from './ydoc'

// Upsert document metadata under a caller-chosen slug. The slug-collision retry
// belongs to the caller, OUTSIDE the transaction. A P2002 aborts the Postgres
// transaction, so a retry in here can only ever hit 25P02 and lose the save.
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
    // A content persist must NOT own metadata: the anchor, the PUT and
    // createDocument all set more authoritative values than title=slug.
    // Overwriting reverted a user-set title on reload and could flip ownerId to
    // the last flusher. UPDATE is therefore a no-op, and CREATE is the no-row backstop.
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
  // The row's slug, never the candidate. On the update branch the caller's
  // candidate can name a slug that is not in the database, and it reaches
  // the new-document email's documentUrl.
  return row.slug
}

// Queue connection (non-blocking operations). Tight command timeout on the
// producer only, so a slow-but-locked enqueue fails into the store hook's
// direct-DB fallback in seconds. A hard Redis outage never reaches that fallback —
// the redlock aborts the store chain first. Never lower the shared 60s
// REDIS_COMMAND_TIMEOUT: it would race the workers' blocking bzpopmin.
const redisClient = createRedisConnection({ ...bullmqConnectionOptions, commandTimeout: 5000 })
const queueConnection = toBullMQConnection(redisClient)

if (!redisClient || !queueConnection) {
  queueLogger.error('Failed to create Redis connection for BullMQ Queue')
  throw new Error('Redis configuration required for queue operations')
}

// Non-null alias: the throw above guarantees it, but the narrowing does not
// survive into the closures below.
const stateRedis = redisClient

// Worker connection (blocking operations - MUST be separate)
// BullMQ uses BRPOPLPUSH which blocks the connection
const createWorkerConnection = () => {
  const conn = createRedisConnection(bullmqWorkerConnectionOptions)
  const bullmqConn = toBullMQConnection(conn)
  if (!bullmqConn) {
    queueLogger.error('Failed to create Redis connection for BullMQ Worker')
    throw new Error('Redis configuration required for worker operations')
  }
  return bullmqConn
}

export const StoreDocumentQueue = new Queue<StoreDocumentData>('store-documents', {
  connection: queueConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    // BullMQ job keys carry no TTL, so volatile-lru can never evict them.
    // Unbounded retention walks the shared Redis into OOM, which flips every
    // save onto the inline DB fallback. The DLQ keeps the recovery payloads.
    removeOnComplete: {
      count: 100,
      age: 3600
    },
    removeOnFail: {
      count: 200,
      age: 7 * 24 * 3600
    }
  }
})

// Dead Letter Queue for permanently failed jobs. Nothing here expires on its
// own. No worker completes a DLQ job, so removeOnComplete below never fires and
// drainStoreDeadLetterQueue's job.remove() is the only thing that clears an entry.
export const DeadLetterQueue = new Queue<DeadLetterJobData>('store-documents-dlq', {
  connection: queueConnection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 500,
      age: 30 * 24 * 3600
    }
  }
})

// scripts/drain-store-dlq.ts is the only consumer, so entries are retained until
// an operator replays them and the depth alert is the bound. Cap the inline blob
// anyway: a sustained store failure must not accumulate multi-MB base64 into the
// Redis OOM the main queue's bounds guard.
const DLQ_MAX_INLINE_STATE_BYTES = 512 * 1024

// Only 'error' is wired here; the rest of the job events ride the Worker below.
StoreDocumentQueue.on('error', (err: Error) => {
  queueLogger.error({ err }, 'Queue error')
  captureUnknown(err)
})

// Claim-check: the raw Y.js buffer lives in its own TTL'd Redis key and the job
// carries only the reference. Multi-MB base64 strings never ride through BullMQ's
// JSON serialization on the WS event loop or linger in job hashes.
const STATE_KEY_PREFIX = 'store-doc-state:'
// Covers the retry ladder (~30s) with wide margin. Accepted payload-less-DLQ
// paths: a job waiting >TTL for its FIRST run (worker outage/backlog), and
// volatile-lru evicting state keys under memory pressure. Those state keys are
// the only TTL'd keys whose loss matters. The next debounced save supersedes either.
const STATE_KEY_TTL_SECONDS = 3600

// Colon-free by contract: BullMQ reserves ':' as its Redis key separator and
// validateOptions throws on custom ids containing it — '-' joins, always.
// The 10s window + state fingerprint dedupes identical cross-instance saves
// while a byte-different final flush in the same window still lands.
export function buildStoreJobId(documentName: string, state: Uint8Array): string {
  const timeWindow = Math.floor(Date.now() / 10000)
  const stateHash = Bun.hash(state).toString(36)
  return `doc-${documentName.replaceAll(':', '_')}-${timeWindow}-${state.byteLength}-${stateHash}`
}

export async function enqueueStoreDocument(params: EnqueueStoreDocumentParams): Promise<void> {
  // A finished job with this id makes BullMQ drop the add, and its bytes are already
  // saved or dead-lettered. The key would only be an orphan for an hour (#704). A live
  // job keeps the SET: it re-arms an evicted key for a delayed retry. Never delete the
  // key after a duplicate add instead: add returns a Job then, and it may be live.
  const existing = await StoreDocumentQueue.getJobState(params.jobId)
  if (existing === 'completed' || existing === 'failed') return

  const stateKey = STATE_KEY_PREFIX + params.jobId
  await stateRedis.set(stateKey, params.state, 'EX', STATE_KEY_TTL_SECONDS)
  try {
    await StoreDocumentQueue.add(
      'store-document',
      {
        documentName: params.documentName,
        stateKey,
        context: params.context,
        commitMessage: params.commitMessage,
        trigger: params.trigger,
        triggeredBy: params.triggeredBy,
        contributors: params.contributors
      },
      { jobId: params.jobId }
    )
  } catch (err) {
    // Usually no job will ever read this payload, and refreshPendingStateKeyTtls
    // cannot shorten a key whose job is on neither `wait` nor `paused`. A producer
    // command timeout can still leave the job hash, which then burns its retries.
    // Fire-and-forget, so a delete on the same wedged Redis cannot mask the error.
    stateRedis.del(stateKey).catch(() => {})
    throw err
  }
}

// One hydrated slice per pass. An entry embeds up to DLQ_MAX_INLINE_STATE_BYTES
// as base64. Hydrating a whole queue to read its data is the +428 MB mistake
// refreshPendingStateKeyTtls exists to avoid.
const DLQ_DRAIN_BATCH = 50

// DLQ states with no worker to move them. BullMQ appends 'paused' whenever
// 'waiting' is present and applies the range per type. Both the count and the
// slice below are therefore wider than these three names suggest.
const DLQ_PARKED_STATES = ['waiting', 'delayed', 'prioritized'] as const

// Past this age the entry's document may have been hard-purged, which erases the
// metadata row and cascades the versions. A replay then reads as a first save,
// recreates the document under the DLQ's owner and re-sends its creation email.
// Nothing here can tell that from a first save genuinely lost.
const DELETE_RETENTION_MS = config.worker.deleteRetentionDays * 24 * 60 * 60 * 1000

// Replays dead-lettered saves through enqueueStoreDocument so the worker's
// FOR UPDATE merge stays the only code that appends a version. Operator-driven
// (scripts/drain-store-dlq.ts): every entry failed five attempts, so an
// unattended loop would re-run a persistent failure forever.
export async function drainStoreDeadLetterQueue({
  apply,
  documentId
}: {
  apply: boolean
  /** Narrows the pass to one document. Omit for the operator's drain, which
   * must stay unfiltered. Matched against `documentName`: a DLQ entry names the
   * room, and the room name is the documentId. */
  documentId?: string
}): Promise<StoreDlqDrainResult> {
  const counts = await DeadLetterQueue.getJobCounts(...DLQ_PARKED_STATES)
  // Filtered inside the same batch window, never by scanning further. BullMQ has
  // no server-side predicate on job data. Hydrating past the batch to find one
  // document is the +428 MB mistake DLQ_DRAIN_BATCH exists to bound. An entry
  // parked past the window is invisible to a filtered pass.
  const jobs = (await DeadLetterQueue.getJobs([...DLQ_PARKED_STATES], 0, DLQ_DRAIN_BATCH - 1))
    .slice(0, DLQ_DRAIN_BATCH)
    .filter((job) => documentId === undefined || job.data.documentName === documentId)
  const documentIds = [...new Set(jobs.map((job) => job.data.documentName))]

  // The live path refuses a save on a soft-deleted document, so a replay must not
  // resurrect one behind the operator's back. The newest row decides the rest.
  // `createdAt` against `failedAt` is the only thing saying whether the payload is
  // already superseded. No row at all means the replay re-fires the email.
  const [metadataRows, headRows, tombstoneRows] = await Promise.all([
    prisma.documentMetadata.findMany({
      where: { documentId: { in: documentIds } },
      select: { documentId: true, deletedAt: true }
    }),
    prisma.documents.groupBy({
      by: ['documentId'],
      where: { documentId: { in: documentIds } },
      _max: { version: true, createdAt: true }
    }),
    // The purge writes this row, so it is the positive signal. An absent metadata
    // row is not one: three save paths reach a document that never anchored.
    prisma.documentPurgeTombstone.findMany({
      where: { documentId: { in: documentIds } },
      select: { documentId: true }
    })
  ])
  const trashed = new Set(
    metadataRows.filter((row) => row.deletedAt !== null).map((row) => row.documentId)
  )
  const known = new Set(metadataRows.map((row) => row.documentId))
  const purged = new Set(tombstoneRows.map((row) => row.documentId))
  const heads = new Map(headRows.map((row) => [row.documentId, row._max]))

  const result: StoreDlqDrainResult = {
    entries: [],
    replayed: 0,
    discarded: 0,
    skipped: 0,
    unresolved: 0,
    depth: Object.values(counts).reduce((sum, n) => sum + n, 0)
  }

  for (const job of jobs) {
    const data = job.data
    const state = data.state ? Buffer.from(data.state, 'base64') : null
    const head = heads.get(data.documentName)
    const { disposition, headSupersedes } = judgeStoreDlqEntry(
      {
        hasState: state !== null,
        known: known.has(data.documentName),
        trashed: trashed.has(data.documentName),
        purged: purged.has(data.documentName),
        headCreatedAt: head?.createdAt ?? null,
        failedAt: data.failedAt
      },
      Date.now(),
      DELETE_RETENTION_MS
    )

    result.entries.push({
      jobId: job.id ?? '(no id)',
      documentName: data.documentName,
      stateBytes: state?.byteLength ?? 0,
      headVersion: head?.version ?? null,
      headSupersedes,
      failureReason: data.failureReason,
      failedAt: data.failedAt,
      disposition
    })
    if (disposition === 'replay') result.replayed += 1
    if (disposition === 'discard') result.discarded += 1
    if (disposition === 'skip-trashed') result.skipped += 1
    if (disposition === 'unresolved') result.unresolved += 1

    if (!apply) continue

    // The one entry that survives the pass: it may hold a real save, and nothing here
    // says otherwise. If the document later anchors its metadata row, the next drain
    // resolves it to a replay. Every other case is the operator's call.
    if (disposition === 'unresolved') continue

    // Every remaining disposition ends in remove(). Parking a refused entry is what
    // let the reaper age it into a replayable one and resurrect the document on a timer.
    // A trashed entry is no recovery candidate either — the live path (see above)
    // already refused that save while the document was in the trash.
    if (disposition === 'replay' && state) {
      // Copied field by field, not spread. The DLQ carries `state` as base64 and
      // `commitMessage` as optional. The producer takes a Buffer and a required
      // string, and mints its own claim-check key from the new jobId.
      await enqueueStoreDocument({
        jobId: buildStoreJobId(data.documentName, state),
        documentName: data.documentName,
        state,
        context: data.context,
        commitMessage: data.commitMessage ?? '',
        trigger: data.trigger,
        triggeredBy: data.triggeredBy,
        contributors: data.contributors
      })
    }
    // Removed only after the replacement is queued: a duplicate replay costs one
    // extra version row, a lost entry costs the save.
    await job.remove()
  }

  return result
}

// ioredis buffers every queued command until exec(), so the EXPIREs go out in
// chunks. One flat pipeline over a 50k backlog held +164 MB on its own.
const TTL_REFRESH_CHUNK = 1000

// A job can outlive the claim-check TTL in `wait` when the worker is down or
// backlogged — the 2026-07-14 outage turned that into payload-less DLQ
// entries. Re-arming pending jobs' key TTLs keeps any-length outages
// recoverable while the TTL stays the volatile-lru OOM backstop.
export async function refreshPendingStateKeyTtls(): Promise<number> {
  // Ids off the list, never getJobs. Hydrating every job hash just to read a key
  // that enqueueStoreDocument derives from the job id cost +428 MB of WS heap at
  // a 50k backlog. BullMQ 6.x keeps paused jobs on `wait`. `paused` is read because
  // an older BullMQ pause RENAMEd wait into it, and resume drains it in batches.
  const [waiting, paused] = await Promise.all([
    stateRedis.lrange(StoreDocumentQueue.toKey('wait'), 0, -1),
    stateRedis.lrange(StoreDocumentQueue.toKey('paused'), 0, -1)
  ])
  const jobIds = waiting.concat(paused)

  let refreshed = 0
  for (let start = 0; start < jobIds.length; start += TTL_REFRESH_CHUNK) {
    const end = Math.min(start + TTL_REFRESH_CHUNK, jobIds.length)
    const pipeline = stateRedis.pipeline()
    for (let i = start; i < end; i++) {
      pipeline.expire(STATE_KEY_PREFIX + jobIds[i], STATE_KEY_TTL_SECONDS)
    }
    const results = (await pipeline.exec()) ?? []
    refreshed += results.filter(([, result]) => result === 1).length
  }
  return refreshed
}

// Dequeue-liveness signal for the worker /health: a healthy worker bounds
// oldest-waiting age near zero. A parked fetch loop (dead blocking client)
// grows that age forever with isRunning() still true. Retries back off in
// `delayed`, so this cannot false-positive on the retry ladder.
export async function getStoreQueueOldestWaitingAgeMs(): Promise<number | null> {
  // Range [-1, -1] = the wait list's tail — BullMQ LPUSHes new jobs onto the
  // head, so the tail is the oldest waiting job.
  const [oldest] = await StoreDocumentQueue.getJobs(['waiting'], -1, -1)
  return oldest ? Date.now() - oldest.timestamp : null
}

async function resolveJobState(data: StoreDocumentData): Promise<Buffer> {
  if (data.stateKey) {
    const buf = await stateRedis.getBuffer(data.stateKey)
    if (buf) return buf
  }
  if (data.state) return Buffer.from(data.state, 'base64')
  throw new Error(`Store job state missing or expired (${data.stateKey ?? 'no stateKey'})`)
}

type PhaseMs = Partial<Record<StoreJobPhase, number>>
type MemorySample = { rss: number; heapUsed: number; arrayBuffers: number }

const HEAD_WARN_BYTES = 4 * 1024 * 1024
const HEAD_GROWTH_MIN_BYTES = 1024 * 1024
const HEAD_GROWTH_RATIO = 1.25

const sampleMemory = (): MemorySample | null => {
  try {
    const { rss, heapUsed, arrayBuffers } = process.memoryUsage()
    return { rss, heapUsed, arrayBuffers }
  } catch {
    return null
  }
}

// Every metric and log call in the store job goes through these helpers. A throw
// after the commit would retry a durable save and append a duplicate row, so no
// helper ever throws.
const recordStorePhases = (phaseMs: PhaseMs, incomingBytes: number) => {
  try {
    const size_class = sizeClass(incomingBytes)
    for (const [phase, ms] of Object.entries(phaseMs)) {
      storeJobPhaseSeconds.observe({ phase, size_class }, ms / 1000)
    }
  } catch {
    // The save outranks its phase samples.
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
    // The save is durable; only its count is lost.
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
    // The save outranks its size sample.
  }
}

const roundMs = (phaseMs: PhaseMs): PhaseMs =>
  Object.fromEntries(Object.entries(phaseMs).map(([k, v]) => [k, Math.round(v * 10) / 10]))

// Track post-commit tasks (content-change fan-out and new-document emails) so
// SIGTERM drains them cleanly before closing queues, Postgres, and Redis.
const pendingPostCommitTasks = new Set<Promise<unknown>>()

const trackPostCommitTask = (task: Promise<unknown>): void => {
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
  // Worker MUST have dedicated connection (uses blocking commands)
  const workerConnection = createWorkerConnection()

  const worker = new Worker<StoreDocumentData>(
    'store-documents',
    async (job: Job<StoreDocumentData>) => {
      const { data } = job
      let rawState: Buffer | null = null
      // Each phase sums across slug retries and is observed once, in the finally block.
      const phaseMs: PhaseMs = {}
      const addPhase = (phase: StoreJobPhase, since: number) => {
        phaseMs[phase] = (phaseMs[phase] ?? 0) + (performance.now() - since)
      }
      let incomingBytes = 0
      const memoryBefore = sampleMemory()

      try {
        const startTime = Date.now()
        const context = data.context

        // Decode + metadata strip run in this worker, never in the WS store hook.
        // That work is the CPU-heavy half of a save and it must stay off the event
        // loop serving live connections.
        const fetchStarted = performance.now()
        rawState = await resolveJobState(data)
        addPhase('state_fetch', fetchStarted)
        let incoming: Uint8Array | null = toUint8ArrayView(rawState)
        incomingBytes = incoming.byteLength

        const baseSlug = context.slug || data.documentName

        // The slug retry wraps the WHOLE transaction. A P2002 aborts the Postgres
        // transaction, so retrying inside it only ever hit 25P02, and the next
        // debounce re-enqueued into the same dead end.
        const persisted = await withUniqueSlug(baseSlug, (candidateSlug) =>
          persistSnapshot(prisma, {
            documentId: data.documentName,
            incoming: incoming!,
            commitMessage: data.commitMessage || '',
            trigger: data.trigger ?? null,
            // Attribution is read top-level only: the serialized context carries a second
            // copy whose explicit null the store hook has already resolved.
            triggeredBy: data.triggeredBy ?? null,
            contributors: data.contributors ?? [],
            forced: Boolean(context.versionForceKey),
            skipUnchanged: config.docStore.skipUnchanged,
            addPhase,
            // Creates only a row the anchor never wrote: it failed, had no slug, or ceded
            // the slug to another id (then the slug gets a suffix). The owner is the save's
            // last editor, the creator in a one-editor room. A direct connection needs a
            // metadata row first, so it always takes update: {}.
            onFirstSave: (tx) =>
              upsertDocumentMetadata(tx, {
                documentId: data.documentName,
                slug: candidateSlug,
                title: baseSlug,
                ...firstEditOwner(context.user)
              })
          })
        )
        // Release raw state immediately after commit so card/preview decode does not pin two copies.
        rawState = null
        incoming = null
        const { outcome, version, versionData, previousBytes, createdSlug } = persisted

        countOutcome(outcome)

        // Claim-check key served its purpose; TTL remains the backstop.
        if (data.stateKey) {
          stateRedis.del(data.stateKey).catch(() => {})
        }

        // Fire-and-forget. The save is already committed and the claim-check key is
        // deleted. An awaited reject here would therefore re-throw a durable save into a
        // payload-less DLQ retry plus a false 'failed' metric.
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
          // The head already holds these bytes, so nothing changed for a summary,
          // a preview or a content-change notice.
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

        enqueueChangeSummary({ documentId: data.documentName, version })

        let sectionPrintsUnchanged = false
        const cardStarted = performance.now()
        // One decode feeds cardData, grid preview, and sectionPrints outside the store lock.
        const decoded = ydocToPmJson(versionData)
        const json = decoded.ok ? decoded.json : null
        try {
          await refreshCardData(prisma, { documentId: data.documentName, version, json })
          await refreshDocumentGridPreview(prisma, { documentId: data.documentName, json })
        } catch (err) {
          queueLogger.warn(
            { err, documentId: data.documentName },
            'Failed to persist document grid preview'
          )
        }
        try {
          const printOutcome = computeDocumentSectionPrintsOutcome(json, versionData.byteLength)
          if (!printOutcome.prints) {
            queueLogger.debug(
              {
                documentId: data.documentName,
                version,
                reason: decoded.ok ? printOutcome.reason : 'decode-failed',
                bytes: versionData.byteLength
              },
              'Skipped document sectionPrints write'
            )
          } else {
            const printsPayload = JSON.stringify(printOutcome.prints)
            const rows = await prisma.$queryRaw<{ unchanged: boolean }[]>`
              WITH prev AS (
                SELECT "sectionPrints"
                FROM "Documents"
                WHERE "documentId" = ${data.documentName} AND version < ${version}
                ORDER BY version DESC
                LIMIT 1
              ),
              updated AS (
                UPDATE "Documents"
                SET "sectionPrints" = CAST(${printsPayload} AS jsonb)
                WHERE "documentId" = ${data.documentName} AND version = ${version}
                RETURNING "sectionPrints"
              )
              SELECT (
                (SELECT "sectionPrints" FROM prev) IS NOT NULL
                AND (SELECT "sectionPrints" FROM updated) IS NOT NULL
                AND (SELECT "sectionPrints" FROM prev) = (SELECT "sectionPrints" FROM updated)
              ) AS unchanged
            `
            sectionPrintsUnchanged = rows[0]?.unchanged === true
          }
        } catch (err) {
          queueLogger.warn(
            { err, documentId: data.documentName, version },
            'Failed to persist document sectionPrints'
          )
        }
        addPhase('card', cardStarted)

        // After the commit, so a slug or P2002 retry counts once. Ids and sizes only.
        noteHeadSize(data.documentName, version, versionData.byteLength, previousBytes, {
          phaseMs: roundMs(phaseMs),
          stateBytes: incomingBytes,
          memoryBefore,
          memoryAfter: sampleMemory()
        })

        // Send email notification AFTER transaction commits (tracked for clean SIGTERM drain)
        if (persisted.isFirst && createdSlug) {
          const userMeta = context.user?.user_metadata
          trackPostCommitTask(
            Promise.resolve()
              .then(() =>
                sendNewDocumentNotification({
                  documentId: data.documentName,
                  documentName: context.slug || data.documentName,
                  slug: createdSlug,
                  creatorEmail: context.user?.email,
                  creatorId: context.user?.sub,
                  creatorName: userMeta?.full_name || userMeta?.name,
                  creatorAvatarUrl: userMeta?.avatar_url,
                  createdAt: new Date()
                })
              )
              .catch((err) => {
                queueLogger.error(
                  { err, documentId: data.documentName },
                  'Failed to send new document notification email'
                )
              })
          )
        }

        publishSaved()

        // Content-change fan-out (tracked for clean SIGTERM drain; gated on
        // JSONB sectionPrints equality so volatile-only churn saves stay silent).
        if (!sectionPrintsUnchanged) {
          trackPostCommitTask(
            Promise.resolve()
              .then(() =>
                fanOutContentChange({
                  documentId: data.documentName,
                  contributors: data.contributors,
                  actorId: data.triggeredBy ?? null
                })
              )
              .catch((err) => {
                queueLogger.error(
                  { err, documentId: data.documentName },
                  'Failed to fan out content change notification'
                )
              })
          )
        } else {
          queueLogger.debug(
            { documentId: data.documentName, version },
            'Skipped content-change fan-out: sectionPrints unchanged from prior head'
          )
        }

        return { success: true, version }
      } catch (err) {
        queueLogger.error({ err, jobId: job.id }, 'Error storing data for job')

        // Final attempt → DLQ. `attemptsMade` counts PRIOR attempts inside the
        // processor (BullMQ increments it in moveToFinished, after we throw). The
        // final of N attempts therefore sees N-1 — hence the +1.
        if (job.attemptsMade + 1 >= (job.opts.attempts || 5)) {
          queueLogger.error({ jobId: job.id }, 'Job exhausted all retries. Moving to DLQ')
          captureUnknown(err)

          // Embed the recovery payload inline while the claim-check key is live.
          // Embed it only when it is small enough to be a safe DLQ resident (see
          // DLQ_MAX_INLINE_STATE_BYTES). A large or outwaited-TTL state
          // dead-letters payload-less — the next debounced save supersedes it.
          let dlqState = data.state
          if (!dlqState) {
            const recoverySource =
              rawState ??
              (data.stateKey ? await stateRedis.getBuffer(data.stateKey).catch(() => null) : null)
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
          if (data.stateKey) {
            stateRedis.del(data.stateKey).catch(() => {})
          }
        }

        throw err // Re-throw to trigger retry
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

      stalledInterval: 60000, // 30s was too aggressive
      maxStalledCount: 2 // After 2 stalls (2 min), consider it failed
    }
  )

  worker.on('active', (job) => recordStoreJobWait(job))

  worker.on('completed', (job) => {
    recordJobOutcome(worker.name, 'completed', job)
    queueLogger.info({ jobId: job.id }, 'Job completed successfully')
  })

  worker.on('failed', (job, err) => {
    // BullMQ emits this after every attempt, with attemptsMade already counted. Only the
    // last attempt dead-letters, so only it is `failed` and pages (#726). The rest are `retried`.
    const last = !job || job.attemptsMade >= (job.opts.attempts || 5)
    recordJobOutcome(worker.name, last ? 'failed' : 'retried')
    if (job) {
      queueLogger.error({ jobId: job.id, err }, 'Worker: Job failed')
    }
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

// Stop the producer queues on shutdown. The shared ioredis connections aren't
// released by close() (BullMQ owns them as shared). The process exit reaps the
// sockets, so this just flushes and detaches the queues.
export const closeQueues = async () => {
  await Promise.all([StoreDocumentQueue.close(), DeadLetterQueue.close()])
}
