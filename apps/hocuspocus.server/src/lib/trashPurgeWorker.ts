/**
 * Worker-only bulk Trash purge processor and BullMQ worker factory (#216).
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import type { Job } from 'bullmq'
import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import { createManagedWorker } from './bullmqWorker'
import { drainTombstonedDocuments } from './drainTombstonedDocuments'
import { queueLogger } from './logger'
import { TRASH_PURGE_ATTEMPTS, TRASH_PURGE_QUEUE_NAME, type TrashPurgeJob } from './trashPurgeQueue'

const TRASH_PURGE_BATCH_SIZE = 50

/**
 * Injected already bound to its client, so `lib` neither reaches up into
 * `api/services` nor names Supabase. Null when no service-role client exists.
 */
export type PurgeTrashFootprint = (target: {
  documentId: string
  slug: string
  scope: { trashedByOwner: string }
}) => Promise<{ purged: number }>

export interface TrashPurgeDeps {
  prisma: PrismaClient
  purge: PurgeTrashFootprint | null
  logger: Logger
  batchSize?: number
}

export interface TrashPurgeOutcome {
  purged: number
  failed: number
}

/**
 * Drains a single bulk Trash purge job. For `ids` omitted (empty-all), queries
 * the owner's soft-deleted rows in batches with no overall `take` cap until the
 * Trash is empty, breaking early if a full batch purges nothing so failing rows
 * cannot loop forever.
 */
export const processTrashPurge = async (
  job: TrashPurgeJob,
  deps: TrashPurgeDeps
): Promise<TrashPurgeOutcome> => {
  // Defense-in-depth: a falsy owner would drop Prisma's `ownerId` filter on the
  // empty-all query and match every tenant's trash.
  if (!job.ownerId) return { purged: 0, failed: 0 }
  if (!deps.purge) throw new Error('Supabase service-role client unavailable')

  const { prisma, purge, logger } = deps
  const batchSize = deps.batchSize ?? TRASH_PURGE_BATCH_SIZE
  if (batchSize <= 0) return { purged: 0, failed: 0 }

  let totalPurged = 0
  let totalFailed = 0

  const drainCommon = {
    purge: ({ documentId, slug }: { documentId: string; slug: string }) =>
      purge({ documentId, slug, scope: { trashedByOwner: job.ownerId } }),
    logger,
    logContext: { ownerId: job.ownerId },
    failureMessage: 'Trash document purge failed'
  }

  if (job.ids !== undefined) {
    const uniqueIds = [...new Set(job.ids)]
    if (uniqueIds.length === 0) return { purged: 0, failed: 0 }

    for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
      const chunk = uniqueIds.slice(offset, offset + batchSize)
      const outcome = await drainTombstonedDocuments({
        ...drainCommon,
        batchSize: chunk.length,
        maxBatches: 1,
        nextBatch: () =>
          prisma.documentMetadata.findMany({
            where: {
              documentId: { in: chunk },
              ownerId: job.ownerId,
              deletedAt: { not: null }
            },
            select: { documentId: true, slug: true }
          })
      })
      totalPurged += outcome.purged
      totalFailed += outcome.failed
    }
  } else {
    const outcome = await drainTombstonedDocuments({
      ...drainCommon,
      batchSize,
      nextBatch: () =>
        prisma.documentMetadata.findMany({
          where: { ownerId: job.ownerId, deletedAt: { not: null } },
          orderBy: { deletedAt: 'asc' },
          select: { documentId: true, slug: true },
          take: batchSize
        })
    })
    totalPurged = outcome.purged
    totalFailed = outcome.failed
  }

  if (totalPurged > 0 || totalFailed > 0) {
    logger.info(
      { ownerId: job.ownerId, purged: totalPurged, failed: totalFailed },
      '🧹 Trash purge job finished'
    )
  }

  return { purged: totalPurged, failed: totalFailed }
}

export const createTrashPurgeWorker = (deps: TrashPurgeDeps) =>
  createManagedWorker<TrashPurgeJob, TrashPurgeOutcome>({
    queueName: TRASH_PURGE_QUEUE_NAME,
    processor: (job: Job<TrashPurgeJob>) => processTrashPurge(job.data, deps),
    logger: queueLogger,
    workerOptions: { concurrency: 1 },
    defaultAttempts: TRASH_PURGE_ATTEMPTS,
    onFailed: (job, err, terminal) => {
      queueLogger.warn({ jobId: job?.id, terminal, err }, 'Trash purge job failed')
    }
  })
