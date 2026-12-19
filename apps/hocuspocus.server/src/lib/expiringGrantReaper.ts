import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import { type DocumentAccessEvent, publishDocumentAccessEvent } from './accessRealtime'
import { hasRoleAtLeast, resolveGeneralAccess } from './documentAccess'
import {
  type AccessMirrorDeps,
  resolveMirrorDeps,
  stampDocumentMembersLeft,
  type StampMembersLeft
} from './documentAccessMirror'
import { lockDocumentGrant, withDocumentAccessLock } from './documentAccessTransactions'

export const GRANT_EXPIRY_REAPER_INTERVAL_MS = 5 * 60_000
export const GRANT_EXPIRY_REAPER_LOCK_KEY = 'grant-expiry-reaper-lease'
// Half the interval so a tick never blocks on the prior window's lease.
export const GRANT_EXPIRY_REAPER_LOCK_TTL_S = Math.max(
  1,
  Math.floor(GRANT_EXPIRY_REAPER_INTERVAL_MS / 2000)
)

const DEFAULT_BATCH_SIZE = 100
const DEFAULT_MAX_PER_SWEEP = 1000

export interface ExpiringGrantReaperSummary {
  scanned: number
  reaped: number
  skipped: number
  failed: number
  evictedInviteOnly: number
  downgradedPublic: number
}

export interface ExpiringGrantEffects {
  mirror?: Partial<AccessMirrorDeps>
  stampMembersLeft?: StampMembersLeft
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
}

export interface ExpiringGrantReaperDeps {
  prisma: PrismaClient
  logger: Pick<Logger, 'info' | 'warn' | 'error'>
  batchSize?: number
  maxPerSweep?: number
  now?: () => Date
  effects?: ExpiringGrantEffects
}

export interface ExpiringGrantReaper {
  run: () => Promise<ExpiringGrantReaperSummary>
}

export type ReapExpiredGrantOutcome =
  { status: 'reaped'; visibility: 'invite' | 'public' } | { status: 'skipped' }

/**
 * Revokes one expired grant under the `doc-access -> doc-grant` lock order.
 * Deletes the Supabase grant mirror first; branches `left_at` and WS close on visibility.
 */
export async function reapExpiredDocumentGrant(args: {
  prisma: PrismaClient
  documentId: string
  userId: string
  now?: Date
  logger: Pick<Logger, 'warn'>
  effects?: ExpiringGrantEffects
}): Promise<ReapExpiredGrantOutcome> {
  const now = args.now ?? new Date()
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const stampLeft = args.effects?.stampMembersLeft ?? stampDocumentMembersLeft
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent

  const txResult = await withDocumentAccessLock(args.prisma, args.documentId, async (tx) => {
    await lockDocumentGrant(tx, args.documentId, args.userId)

    const grant = await tx.documentGrant.findUnique({
      where: { documentId_userId: { documentId: args.documentId, userId: args.userId } },
      select: { revokedAt: true, expiresAt: true }
    })
    if (!grant || grant.revokedAt !== null || !grant.expiresAt || grant.expiresAt > now) {
      return { status: 'skipped' as const }
    }

    const doc = await tx.documentMetadata.findUnique({
      where: { documentId: args.documentId },
      select: { ownerId: true, generalAccess: true, isPrivate: true, readOnly: true }
    })

    // Fail closed: delete Supabase grant mirror before stamping revokedAt in Prisma.
    await mirror.deleteGrant({ documentId: args.documentId, userId: args.userId })

    await tx.documentGrant.update({
      where: { documentId_userId: { documentId: args.documentId, userId: args.userId } },
      data: { revokedAt: now }
    })

    return {
      status: 'reaped' as const,
      ownerId: doc?.ownerId ?? null,
      generalAccess: doc ? resolveGeneralAccess(doc) : ('invite' as const)
    }
  })

  if (txResult.status !== 'reaped') return { status: 'skipped' }

  if (txResult.generalAccess === 'invite') {
    try {
      await stampLeft({ documentId: args.documentId, userIds: [args.userId], now })
    } catch (err) {
      args.logger.warn(
        { err, documentId: args.documentId, userId: args.userId },
        'Failed to stamp left_at after expiring invite-only grant'
      )
    }
    void publish({
      documentId: args.documentId,
      action: 'access-removed',
      ownerId: txResult.ownerId,
      userIds: [args.userId],
      timestamp: now.toISOString()
    })
    return { status: 'reaped', visibility: 'invite' }
  }

  // Public document: keep chat membership intact and re-scope open sockets via 4410.
  void publish({
    documentId: args.documentId,
    action: 'access-changed',
    ownerId: txResult.ownerId,
    userIds: [args.userId],
    readOnly: !hasRoleAtLeast(txResult.generalAccess, 'edit'),
    timestamp: now.toISOString()
  })
  return { status: 'reaped', visibility: 'public' }
}

/** Sweeps active `DocumentGrant` rows past `expiresAt` in bounded batches. */
export const createExpiringGrantReaper = (deps: ExpiringGrantReaperDeps): ExpiringGrantReaper => {
  const batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH_SIZE)
  const maxPerSweep = Math.max(batchSize, deps.maxPerSweep ?? DEFAULT_MAX_PER_SWEEP)
  const getNow = deps.now ?? (() => new Date())

  const run = async (): Promise<ExpiringGrantReaperSummary> => {
    const now = getNow()
    const summary: ExpiringGrantReaperSummary = {
      scanned: 0,
      reaped: 0,
      skipped: 0,
      failed: 0,
      evictedInviteOnly: 0,
      downgradedPublic: 0
    }
    const seen = new Set<string>()

    while (summary.scanned < maxPerSweep) {
      const remaining = maxPerSweep - summary.scanned
      const take = Math.min(batchSize, remaining)
      const candidates = await deps.prisma.documentGrant.findMany({
        where: { revokedAt: null, expiresAt: { lte: now } },
        orderBy: { expiresAt: 'asc' },
        take,
        select: { documentId: true, userId: true }
      })

      if (candidates.length === 0) break

      let progressed = false
      for (const candidate of candidates) {
        const key = `${candidate.documentId}:${candidate.userId}`
        if (seen.has(key)) continue
        seen.add(key)
        progressed = true
        summary.scanned += 1

        try {
          const outcome = await reapExpiredDocumentGrant({
            prisma: deps.prisma,
            documentId: candidate.documentId,
            userId: candidate.userId,
            now,
            logger: deps.logger,
            effects: deps.effects
          })
          if (outcome.status === 'skipped') {
            summary.skipped += 1
          } else {
            summary.reaped += 1
            if (outcome.visibility === 'invite') summary.evictedInviteOnly += 1
            else summary.downgradedPublic += 1
          }
        } catch (err) {
          summary.failed += 1
          deps.logger.warn(
            { err, documentId: candidate.documentId, userId: candidate.userId },
            'Failed to reap expired document grant'
          )
        }
      }

      if (candidates.length < take || !progressed) break
    }

    if (summary.reaped > 0 || summary.failed > 0) {
      deps.logger.info(summary, 'Expiring grant reaper sweep completed')
    }
    return summary
  }

  return { run }
}
