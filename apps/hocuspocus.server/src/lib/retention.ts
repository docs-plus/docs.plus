import type { Logger } from 'pino'

import { Prisma, type PrismaClient } from '../generated/prisma/client'
import { MACHINE_VERSION_TRIGGERS } from '../types'
import { drainTombstonedDocuments } from './drainTombstonedDocuments'
import { type RetentionPass, retentionPassErrorsTotal } from './metrics/worker'

const PRUNE_BATCH_SIZE = 1000
const PRUNE_MAX_BATCHES = 10

const drainDeleteBatches = async (deleteOneBatch: () => Promise<number>): Promise<number> => {
  let total = 0
  for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch += 1) {
    const deleted = await deleteOneBatch()
    total += deleted
    if (deleted < PRUNE_BATCH_SIZE) break
  }
  return total
}

const recordRetentionPassError = (pass: RetentionPass): void => {
  try {
    retentionPassErrorsTotal.inc({ pass })
  } catch {
    // A metric failure must never abort the remaining retention passes.
  }
}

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
 * The four hourly passes, behind one call. They live here rather than in the
 * worker entry point because that file has top-level `await` and `process.exit`,
 * so importing a rule from it boots a worker and no test can reach one.
 */
export const createRetention = (deps: RetentionDeps): { run: () => Promise<void> } => {
  const { prisma, purge, logger } = deps

  const cleanupExpiredLogs = async (): Promise<void> => {
    try {
      const cutoff = new Date()
      const emailDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "EmailSentLog"
        WHERE id IN (
          SELECT id FROM "EmailSentLog"
          WHERE "expiresAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )
      const pushDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "PushSentLog"
        WHERE id IN (
          SELECT id FROM "PushSentLog"
          WHERE "expiresAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )

      if (emailDeleted > 0 || pushDeleted > 0) {
        logger.info({ emailDeleted, pushDeleted }, '🧹 Cleaned up expired idempotency logs')
      }
    } catch (err) {
      recordRetentionPassError('expired-logs')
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
      const totalDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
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
      )
      if (totalDeleted > 0) {
        logger.info({ deleted: totalDeleted }, '🧹 Pruned old autosave document versions')
      }
    } catch (err) {
      recordRetentionPassError('autosave-versions')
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
      recordRetentionPassError('soft-deleted-docs')
      logger.warn({ err }, 'Failed to reap soft-deleted documents')
    }
  }

  // Prune settled or expired sharing tokens, ownership transfers, and resolved access requests
  // past 90 days so historical rows stay bounded without affecting active cooldowns.
  const pruneSettledSharingRecords = async (): Promise<void> => {
    try {
      const now = new Date()
      const cutoff = reapCutoff(90, now.getTime())

      const transfersDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "DocumentOwnershipTransfer"
        WHERE id IN (
          SELECT id FROM "DocumentOwnershipTransfer"
          WHERE "expiresAt" < ${cutoff}
             OR "acceptedAt" < ${cutoff}
             OR "declinedAt" < ${cutoff}
             OR "cancelledAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )
      const linksDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "DocumentInviteLink"
        WHERE id IN (
          SELECT id FROM "DocumentInviteLink"
          WHERE "expiresAt" < ${cutoff}
             OR "revokedAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )
      const emailInvitesDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "DocumentEmailInvite"
        WHERE id IN (
          SELECT id FROM "DocumentEmailInvite"
          WHERE "expiresAt" < ${cutoff}
             OR "acceptedAt" < ${cutoff}
             OR "revokedAt" < ${cutoff}
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )
      const requestsDeleted = await drainDeleteBatches(
        () => prisma.$executeRaw`
        DELETE FROM "DocumentAccessRequest"
        WHERE id IN (
          SELECT id FROM "DocumentAccessRequest"
          WHERE status IN ('approved', 'declined')
            AND "resolvedAt" < ${cutoff}
            AND ("cooldownUntil" IS NULL OR "cooldownUntil" < ${now})
          LIMIT ${PRUNE_BATCH_SIZE}
        )`
      )

      if (
        transfersDeleted > 0 ||
        linksDeleted > 0 ||
        emailInvitesDeleted > 0 ||
        requestsDeleted > 0
      ) {
        logger.info(
          { transfersDeleted, linksDeleted, emailInvitesDeleted, requestsDeleted },
          '🧹 Pruned expired sharing records'
        )
      }
    } catch (err) {
      recordRetentionPassError('settled-sharing')
      logger.warn({ err }, 'Failed to prune expired sharing records')
    }
  }

  return {
    run: async () => {
      await cleanupExpiredLogs()
      await pruneAutosaveVersions()
      await reapSoftDeletedDocuments()
      await pruneSettledSharingRecords()
    }
  }
}
