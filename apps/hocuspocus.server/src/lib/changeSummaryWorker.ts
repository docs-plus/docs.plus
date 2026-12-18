/**
 * Worker-only Version card change summary processor.
 * Runs as its own job, never on the persist path: one summary decodes two
 * snapshots and cost 99–148 ms on a 3.7 MB pair (#669).
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import type { Job } from 'bullmq'

import { computeVersionChangeSummary } from '../modules/social-card/domain/versionChangeSummary'
import { createManagedWorker } from './bullmqWorker'
import { CHANGE_SUMMARY_ATTEMPTS, type ChangeSummaryJob } from './changeSummaryQueue'
import { largeDecodeGate, WORKER_LARGE_DECODE_WAIT_MS } from './largeDecodeGate'
import { queueLogger } from './logger'
import { CHANGE_SUMMARY_QUEUE_NAME } from './metrics/registry'
import { type ChangeSummaryOutcome, changeSummaryWritesTotal } from './metrics/worker'
import { prisma } from './prisma'

const count = (outcome: ChangeSummaryOutcome) => changeSummaryWritesTotal.inc({ outcome })

const summarize = async ({ documentId, version }: ChangeSummaryJob): Promise<void> => {
  // This version and the stored one before it. Retention may have thinned either.
  const rows = await prisma.$queryRaw<{ version: number; data: Uint8Array }[]>`
    SELECT version, data FROM "Documents"
    WHERE "documentId" = ${documentId} AND version <= ${version}
    ORDER BY version DESC
    LIMIT 2
  `
  const head = rows[0]
  if (head?.version !== version) {
    count('skipped')
    return
  }
  const largestBytes = Math.max(head.data.byteLength, rows[1]?.data.byteLength ?? 0)
  const gated = await largeDecodeGate.runSync(
    {
      bytes: largestBytes,
      route: 'worker-change-summary',
      waitMs: WORKER_LARGE_DECODE_WAIT_MS
    },
    () =>
      computeVersionChangeSummary(head.data, rows[1]?.data ?? null, (err, tocId) =>
        queueLogger.warn({ err, documentId, version, tocId }, 'Change summary section failed')
      )
  )
  if (!gated.ok) {
    throw new Error('Large decode gate busy for version change summary')
  }
  const summary = gated.value
  // Raw SQL, so `updatedAt` keeps the save time.
  const written = await prisma.$executeRaw`
    UPDATE "Documents" SET "changeSummary" = CAST(${JSON.stringify(summary)} AS jsonb)
    WHERE "documentId" = ${documentId} AND version = ${version}
  `
  count(written > 0 ? 'ok' : 'skipped')
}

export const createChangeSummaryWorker = () =>
  createManagedWorker<ChangeSummaryJob, void>({
    queueName: CHANGE_SUMMARY_QUEUE_NAME,
    processor: (job: Job<ChangeSummaryJob>) => summarize(job.data),
    logger: queueLogger,
    workerOptions: { concurrency: 1 },
    defaultAttempts: CHANGE_SUMMARY_ATTEMPTS,
    onFailed: (job, err, terminal) => {
      if (terminal) count('failed')
      queueLogger.warn({ jobId: job?.id, terminal, err }, 'Version change summary failed')
    }
  })
