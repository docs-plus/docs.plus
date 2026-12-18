import type { Logger } from 'pino'

import { Prisma, type PrismaClient } from '../generated/prisma/client'
import { MACHINE_VERSION_TRIGGERS } from '../types'
import { drainTombstonedDocuments } from './drainTombstonedDocuments'

const PRUNE_BATCH_SIZE = 1000
const PRUNE_MAX_BATCHES = 10

/**
 * Injected already bound to its client, so `lib` neither reaches up into
 * `api/services` nor names Supabase. Null when no service-role client exists,
 * and the reaper then skips. The narrow `scope` is deliberate: the reaper
 * structurally cannot reach the permanent-delete arm.
 */
export type PurgeDocumentFootprint = (target: {
  documentId: string
  slug: string
  scope: { retention: Date }
}) => Promise<{ purged: number }>

export interface RetentionDeps {
  prisma: PrismaClient
  purge: PurgeDocumentFootprint | null
  logger: Logger
  autosaveRetentionDays: number
  deleteRetentionDays: number
}

/** A soft-deleted document is reapable once its tombstone predates this. */
export const reapCutoff = (retentionDays: number, now: number = Date.now()): Date =>
  new Date(now - retentionDays * 24 * 60 * 60 * 1000)

/**
 * The three hourly passes, behind one call. They live here rather than in the
 * worker entry point because that file has top-level `await` and `process.exit`,
 * so importing a rule from it boots a worker and no test can reach one.
 */
export const createRetention = (deps: RetentionDeps): { run: () => Promise<void> } => {
  const { prisma, purge, logger } = deps

  const cleanupExpiredLogs = async (): Promise<void> => {
    try {
      const cutoff = new Date()
      let emailDeleted = 0
      for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
        const deleted = await prisma.$executeRaw`
        DELETE FROM "EmailSentLog"
        WHERE id IN (
          SELECT id FROM "EmailSentLog"
          WHERE "expiresAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
        emailDeleted += deleted
        if (deleted < PRUNE_BATCH_SIZE) break
      }

      let pushDeleted = 0
      for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
        const deleted = await prisma.$executeRaw`
        DELETE FROM "PushSentLog"
        WHERE id IN (
          SELECT id FROM "PushSentLog"
          WHERE "expiresAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
        pushDeleted += deleted
        if (deleted < PRUNE_BATCH_SIZE) break
      }

      if (emailDeleted > 0 || pushDeleted > 0) {
        logger.info({ emailDeleted, pushDeleted }, '🧹 Cleaned up expired idempotency logs')
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to cleanup expired idempotency logs')
    }
  }

  // Thins old autosave snapshots to one per document per day; each day's newest
  // row always survives. A name a person typed is exempt forever, but the names
  // the server mints for itself are not. So a pre-restore backup older than the
  // window is thinned away, and that restore stops being undoable.
  const pruneAutosaveVersions = async (): Promise<void> => {
    if (deps.autosaveRetentionDays <= 0) return
    try {
      let totalDeleted = 0
      for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
        const deleted = await prisma.$executeRaw`
        DELETE FROM "Documents" WHERE id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY "documentId", date_trunc('day', "createdAt")
              ORDER BY version DESC
            ) AS day_rank
            FROM "Documents"
            WHERE ("commitMessage" IS NULL OR "commitMessage" = ''
                   OR "trigger" IN (${Prisma.join(MACHINE_VERSION_TRIGGERS)}))
              AND "createdAt" < now() - ${deps.autosaveRetentionDays} * interval '1 day'
          ) ranked
          WHERE day_rank > 1
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
        totalDeleted += deleted
        if (deleted < PRUNE_BATCH_SIZE) break
      }
      if (totalDeleted > 0) {
        logger.info({ deleted: totalDeleted }, '🧹 Pruned old autosave document versions')
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to prune autosave document versions')
    }
  }

  // The per-document purge is shared with the permanent-delete endpoint. Any
  // step's failure throws and leaves `deletedAt` set, so this pass skips the
  // document and the next pass retries it.
  const reapSoftDeletedDocuments = async (): Promise<void> => {
    if (deps.deleteRetentionDays <= 0) return
    if (!purge) {
      logger.warn('Skipping soft-delete reaper — Supabase service-role client unavailable')
      return
    }
    try {
      const { purged: totalPurged } = await drainTombstonedDocuments({
        nextBatch: async () => {
          const cutoff = reapCutoff(deps.deleteRetentionDays)
          // Oldest tombstones first. If a full batch purges nothing, stop this pass
          // instead of re-selecting the same failing rows on every iteration.
          const candidates = await prisma.documentMetadata.findMany({
            where: { deletedAt: { not: null, lt: cutoff } },
            orderBy: { deletedAt: 'asc' },
            select: { documentId: true, slug: true },
            take: PRUNE_BATCH_SIZE
          })
          return candidates.map((candidate) => ({ ...candidate, cutoff }))
        },
        purge: ({ documentId, slug, cutoff }) =>
          purge({ documentId, slug, scope: { retention: cutoff } }),
        logger,
        batchSize: PRUNE_BATCH_SIZE,
        maxBatches: PRUNE_MAX_BATCHES,
        failureMessage: 'Document purge failed; retry next pass'
      })
      if (totalPurged > 0) logger.info({ purged: totalPurged }, '🧹 Reaped soft-deleted documents')
    } catch (err) {
      logger.warn({ err }, 'Failed to reap soft-deleted documents')
    }
  }

  return {
    run: async () => {
      await cleanupExpiredLogs()
      await pruneAutosaveVersions()
      await reapSoftDeletedDocuments()
    }
  }
}
