import type { Logger } from 'pino'

import type { Prisma, PrismaClient } from '../generated/prisma/client'
import { type DocumentAccessEvent, publishDocumentAccessEvent } from './accessRealtime'
import {
  activeGrantRole,
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  inviteLinkRolesAtOrBelowFloor,
  isAccessNarrowing,
  type KeepGrantEntry,
  MAX_DOCUMENT_GRANTS,
  planInviteOnlyGrants,
  resolveDocumentAccess,
  resolveGeneralAccess
} from './documentAccess'
import {
  type AccessMirrorDeps,
  mirrorOwnedDocumentAccessBestEffort,
  resolveMirrorDeps,
  stampDocumentMembersLeft,
  type StampMembersLeft
} from './documentAccessMirror'
import { handlePrismaError } from './errors'
import { logger } from './logger'
import { forgetPadCards, forgetPadCardsForSlugs } from './padLinkCards'
import { readDocumentSlugs } from './slug'

const txLogger = logger.child({ service: 'document-access-transactions' })

const ACCESS_TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const

// Document lock always precedes per-user grant lock (ADR-0004).
const lockDocumentAccess = (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  documentId: string
) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-access:${documentId}`}), 0)`

export const lockDocumentGrant = (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  documentId: string,
  userId: string
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-grant:${documentId}`}), hashtext(${userId}))`

/** Runs `fn` inside a `doc-access`-locked transaction with standard access timeouts (ADR-0004). */
export const withDocumentAccessLock = <T>(
  prisma: PrismaClient,
  documentId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> =>
  prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, documentId)
    return fn(tx)
  }, ACCESS_TX_OPTIONS)

const withDocumentGrantLock = <T>(
  prisma: PrismaClient,
  documentId: string,
  userId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> =>
  withDocumentAccessLock(prisma, documentId, async (tx) => {
    await lockDocumentGrant(tx, documentId, userId)
    return fn(tx)
  })

export interface AccessTransitionEffects {
  mirror?: Partial<AccessMirrorDeps>
  stampMembersLeft?: StampMembersLeft
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
  forgetPadCards?: (slug: string) => Promise<void>
  logger?: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'error'>>
}

async function revokeBelowFloorInviteLinks(
  tx: Pick<Prisma.TransactionClient, 'documentInviteLink'>,
  documentId: string,
  nextGeneralAccess: GeneralAccess,
  now: Date
): Promise<number> {
  const belowFloor = inviteLinkRolesAtOrBelowFloor(nextGeneralAccess)
  if (belowFloor.length === 0) return 0
  const result = await tx.documentInviteLink.updateMany({
    where: {
      documentId,
      role: { in: belowFloor },
      revokedAt: null
    },
    data: { revokedAt: now }
  })
  return result.count
}

type WriteMetadataFn<TResult> = (
  tx: Prisma.TransactionClient,
  flags: { generalAccess: GeneralAccess; isPrivate: boolean; readOnly: boolean }
) => Promise<{ result: TResult; slug?: string; ownerId?: string | null }>

type CanExceedGrantLimit<
  TNext extends GeneralAccess,
  TKeep extends readonly KeepGrantEntry[] | undefined
> = 'invite' extends TNext ? ([Exclude<TKeep, undefined>] extends [never] ? false : true) : false

interface DocumentAccessTransitionPlanBase<
  TResult,
  TNext extends GeneralAccess,
  TKeep extends readonly KeepGrantEntry[] | undefined
> {
  proceed: true
  existed: boolean
  slug: string
  ownerId: string | null
  prevGeneralAccess: GeneralAccess
  nextGeneralAccess: TNext
  keep?: TKeep
  grantedBy?: string
  /** Re-sync the Supabase mirror when `generalAccess` is unchanged so retries repair prior drift. */
  repairMirror?: boolean
  /** Custom metadata writer; required when `TResult` is non-void. */
  writeMetadata?: WriteMetadataFn<TResult>
}

export type DocumentAccessTransitionPlan<
  TResult = void,
  TNext extends GeneralAccess = GeneralAccess,
  TKeep extends readonly KeepGrantEntry[] | undefined = undefined
> = DocumentAccessTransitionPlanBase<TResult, TNext, TKeep> &
  ([TResult] extends [void] ? unknown : { writeMetadata: WriteMetadataFn<TResult> })

export type DocumentAccessTransitionOutcome<
  TResult = void,
  TAbort = never,
  TCanExceedLimit extends boolean = true
> =
  | ([TAbort] extends [never] ? never : { status: 'aborted'; value: TAbort })
  | (TCanExceedLimit extends true ? { status: 'grant-limit-exceeded' } : never)
  | {
      status: 'ok'
      generalAccess: GeneralAccess
      isPrivate: boolean
      readOnly: boolean
      keptUserIds: string[]
      result: TResult
    }

interface AccessTransitionArgs<TPlan, TAbort> {
  prisma: PrismaClient
  documentId: string
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient,
    now: Date
  ) => Promise<TPlan | { proceed: false; value: TAbort }>
}

/**
 * Locked cross-DB `generalAccess` transition (ADR-0003 & ADR-0004).
 * Enforces `doc-access` before `doc-grant`, fail-closed mirroring, `left_at`, and Live seals.
 */
/* eslint-disable no-redeclare -- TypeScript function overloads */
export function transitionDocumentAccess<
  TResult = void,
  TAbort = never,
  TNext extends GeneralAccess = GeneralAccess,
  TKeep extends readonly KeepGrantEntry[] | undefined = undefined
>(
  args: AccessTransitionArgs<DocumentAccessTransitionPlan<TResult, TNext, TKeep>, TAbort>
): Promise<DocumentAccessTransitionOutcome<TResult, TAbort, CanExceedGrantLimit<TNext, TKeep>>>
export async function transitionDocumentAccess(
  args: AccessTransitionArgs<
    DocumentAccessTransitionPlanBase<unknown, GeneralAccess, readonly KeepGrantEntry[] | undefined>,
    unknown
  >
): Promise<DocumentAccessTransitionOutcome<unknown, unknown, true>> {
  /* eslint-enable no-redeclare */
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const stampLeft = args.effects?.stampMembersLeft ?? stampDocumentMembersLeft
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const forgetCards = args.effects?.forgetPadCards ?? forgetPadCards
  const warnLogger = args.effects?.logger ?? txLogger
  const now = args.now ?? new Date()

  const txResult = await withDocumentAccessLock(args.prisma, args.documentId, async (tx) => {
    const plan = await args.prepare(tx, now)
    if (!plan.proceed) return { status: 'aborted' as const, value: plan.value }

    const nextFlags = generalAccessToLegacyFlags(plan.nextGeneralAccess)
    const nextLockstep = { generalAccess: plan.nextGeneralAccess, ...nextFlags }
    const generalAccessChanged = plan.existed && plan.prevGeneralAccess !== plan.nextGeneralAccess
    const narrowing = plan.existed
      ? isAccessNarrowing(plan.prevGeneralAccess, plan.nextGeneralAccess)
      : plan.nextGeneralAccess !== 'edit'
    const widening = plan.existed && !narrowing && generalAccessChanged
    const keepEntries = plan.keep ?? []

    const writeMeta = async (): Promise<{
      result: unknown
      slug: string
      ownerId: string | null
    }> => {
      if (plan.writeMetadata) {
        const written = await plan.writeMetadata(tx, nextLockstep)
        return {
          result: written.result,
          slug: written.slug ?? plan.slug,
          ownerId: written.ownerId !== undefined ? written.ownerId : plan.ownerId
        }
      }
      await tx.documentMetadata.update({
        where: { documentId: args.documentId },
        data: nextLockstep
      })
      return { result: undefined, slug: plan.slug, ownerId: plan.ownerId }
    }

    if (plan.nextGeneralAccess === 'invite') {
      const existingActiveGrants = plan.existed
        ? await tx.documentGrant.findMany({
            where: {
              documentId: args.documentId,
              revokedAt: null,
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
            },
            select: { userId: true, role: true, expiresAt: true }
          })
        : []

      const invitePlan = planInviteOnlyGrants({
        existingActiveGrants,
        keep: keepEntries,
        ownerId: plan.ownerId,
        prevGeneralAccess: plan.prevGeneralAccess,
        now
      })
      if (!invitePlan.ok) return { status: 'grant-limit-exceeded' as const }

      // Acquire per-user grant locks in sorted order AFTER doc-access to prevent deadlocks.
      const sortedUpsertUserIds = invitePlan.upserts.map((entry) => entry.userId).sort()
      for (const userId of sortedUpsertUserIds) {
        await lockDocumentGrant(tx, args.documentId, userId)
      }

      const needsInviteTransition =
        !plan.existed || generalAccessChanged || keepEntries.length > 0 || plan.repairMirror

      // Fail-closed order: grant mirror -> document_access mirror -> Prisma writes.
      if (needsInviteTransition) {
        await mirror.syncGrants({ documentId: args.documentId, grants: invitePlan.merged })
        await mirror.writeDocumentAccess({
          documentId: args.documentId,
          generalAccess: 'invite',
          isPrivate: true,
          ownerId: plan.ownerId,
          isDeleted: false
        })
      }

      const grantor = plan.grantedBy ?? plan.ownerId ?? ''
      for (const entry of invitePlan.upserts) {
        await tx.documentGrant.upsert({
          where: { documentId_userId: { documentId: args.documentId, userId: entry.userId } },
          create: {
            documentId: args.documentId,
            userId: entry.userId,
            role: entry.role,
            grantedBy: grantor,
            expiresAt: entry.expiresAt
          },
          update: {
            role: entry.role,
            grantedBy: grantor,
            revokedAt: null,
            expiresAt: entry.expiresAt
          }
        })
      }

      const written =
        plan.writeMetadata || !plan.existed || generalAccessChanged || keepEntries.length > 0
          ? await writeMeta()
          : { result: undefined, slug: plan.slug, ownerId: plan.ownerId }

      const slugsToForget =
        plan.existed && (generalAccessChanged || keepEntries.length > 0)
          ? await readDocumentSlugs(tx, args.documentId, written.slug)
          : []

      return {
        status: 'ok' as const,
        kind: 'invite-only' as const,
        existed: plan.existed,
        generalAccessChanged,
        hadKeepWrites: keepEntries.length > 0,
        slug: written.slug,
        slugsToForget,
        ownerId: written.ownerId,
        nextLockstep,
        keptUserIds: invitePlan.keptUserIds,
        changedUserIds: invitePlan.changedUserIds,
        result: written.result
      }
    }

    if (narrowing) {
      await mirror.writeDocumentAccess({
        documentId: args.documentId,
        generalAccess: plan.nextGeneralAccess,
        isPrivate: false,
        ownerId: plan.ownerId,
        isDeleted: false
      })
    }

    if (widening) {
      await revokeBelowFloorInviteLinks(tx, args.documentId, plan.nextGeneralAccess, now)
    }

    const written =
      plan.writeMetadata || !plan.existed || generalAccessChanged || plan.repairMirror
        ? await writeMeta()
        : { result: undefined, slug: plan.slug, ownerId: plan.ownerId }

    const slugsToForget =
      plan.existed && narrowing ? await readDocumentSlugs(tx, args.documentId, written.slug) : []

    return {
      status: 'ok' as const,
      kind: 'public' as const,
      existed: plan.existed,
      generalAccessChanged,
      narrowing,
      widening,
      repairMirror: Boolean(plan.repairMirror),
      slug: written.slug,
      slugsToForget,
      ownerId: written.ownerId,
      nextLockstep,
      result: written.result
    }
  })

  if (txResult.status !== 'ok') return txResult

  if (txResult.kind === 'invite-only') {
    if (txResult.existed && (txResult.generalAccessChanged || txResult.hadKeepWrites)) {
      const keepWithOwner = txResult.ownerId
        ? [txResult.ownerId, ...txResult.keptUserIds]
        : txResult.keptUserIds
      try {
        await stampLeft({ documentId: args.documentId, keepUserIds: keepWithOwner, now })
      } catch (err) {
        warnLogger.warn(
          { err, documentId: args.documentId },
          'Failed to stamp left_at for unkept members after invite-only transition'
        )
      }
      if (txResult.slugsToForget.length > 0) {
        void forgetPadCardsForSlugs(txResult.slugsToForget, forgetCards)
      }
      void publish({
        documentId: args.documentId,
        action: 'invite-only',
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        ownerId: txResult.ownerId,
        keptUserIds: txResult.keptUserIds,
        changedUserIds: txResult.changedUserIds,
        timestamp: now.toISOString()
      })
    }
    return {
      status: 'ok',
      ...txResult.nextLockstep,
      keptUserIds: txResult.keptUserIds,
      result: txResult.result
    }
  }

  // Post-commit mirror for widening or explicit idempotent mirror repair.
  if (txResult.widening || (!txResult.narrowing && txResult.existed && txResult.repairMirror)) {
    await mirror.writeDocumentAccess({
      documentId: args.documentId,
      generalAccess: txResult.nextLockstep.generalAccess,
      isPrivate: false,
      ownerId: txResult.ownerId,
      isDeleted: false
    })
  } else if (!txResult.existed && txResult.ownerId && !txResult.narrowing) {
    await mirrorOwnedDocumentAccessBestEffort({
      documentId: args.documentId,
      ownerId: txResult.ownerId,
      writeMirror: mirror.writeDocumentAccess
    })
  }

  if (txResult.slugsToForget.length > 0) {
    void forgetPadCardsForSlugs(txResult.slugsToForget, forgetCards)
  }

  if (txResult.generalAccessChanged) {
    void publish({
      documentId: args.documentId,
      action: 'access-changed',
      generalAccess: txResult.nextLockstep.generalAccess,
      isPrivate: false,
      readOnly: txResult.nextLockstep.readOnly,
      ownerId: txResult.ownerId,
      timestamp: now.toISOString()
    })
  }

  return {
    status: 'ok',
    ...txResult.nextLockstep,
    keptUserIds: [],
    result: txResult.result
  }
}

export interface CancelledOwnershipTransfer {
  id: string
  documentId: string
  slug: string
  title: string | null
  fromOwnerId: string
  toUserId: string | null
  toEmail: string
}

/**
 * Cancels every unclosed pending ownership transfer matching `where` inside an active
 * locked transaction, returning only the unexpired rows that warrant a cancellation notice.
 */
async function cancelPendingOwnershipTransfers(
  tx: Prisma.TransactionClient,
  args: {
    documentId: string
    slug: string
    title: string | null
    now: Date
    recipientWhere?: Prisma.DocumentOwnershipTransferWhereInput
  }
): Promise<CancelledOwnershipTransfer[]> {
  const openWhere: Prisma.DocumentOwnershipTransferWhereInput = {
    documentId: args.documentId,
    ...args.recipientWhere,
    acceptedAt: null,
    declinedAt: null,
    cancelledAt: null
  }
  const active = await tx.documentOwnershipTransfer.findMany({
    where: { ...openWhere, expiresAt: { gt: args.now } },
    select: { id: true, fromOwnerId: true, toUserId: true, toEmail: true }
  })

  await tx.documentOwnershipTransfer.updateMany({
    where: openWhere,
    data: { cancelledAt: args.now }
  })

  return active.map((row) => ({
    id: row.id,
    documentId: args.documentId,
    slug: args.slug,
    title: args.title,
    fromOwnerId: row.fromOwnerId,
    toUserId: row.toUserId,
    toEmail: row.toEmail
  }))
}

export interface DocumentDeletionPlan {
  proceed: true
  ownerId: string | null
  slug: string
  title?: string | null
  generalAccess: GeneralAccess
}

export type DocumentDeletionOutcome<TAbort = never> =
  | { status: 'aborted'; value: TAbort }
  | { status: 'ok'; gone: true }
  | { status: 'ok'; gone: false; cancelledTransfers: CancelledOwnershipTransfer[] }

/**
 * Locked soft-delete or restore transition (`doc-access`, ADR-0004).
 * Runs fail-closed mirroring, `P2025` idempotency, pad-card invalidation, and post-commit Live seals.
 */
export async function transitionDocumentDeletion<TAbort = never>(args: {
  prisma: PrismaClient
  documentId: string
  deletedAt: Date | null
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient
  ) => Promise<DocumentDeletionPlan | { proceed: false; value: TAbort }>
}): Promise<DocumentDeletionOutcome<TAbort>> {
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const forgetCards = args.effects?.forgetPadCards ?? forgetPadCards
  const errorLogger = args.effects?.logger ?? txLogger
  const now = args.now ?? new Date()

  const txResult = await withDocumentAccessLock(args.prisma, args.documentId, async (tx) => {
    const plan = await args.prepare(tx)
    if (!plan.proceed) return { status: 'aborted' as const, value: plan.value }

    const isPrivate = plan.generalAccess === 'invite'

    // Fail closed: soft-delete and Invite-only restore write mirror before Prisma.
    if (args.deletedAt !== null || isPrivate) {
      await mirror.writeDocumentAccess({
        documentId: args.documentId,
        generalAccess: plan.generalAccess,
        isPrivate,
        ownerId: plan.ownerId,
        isDeleted: true
      })
    }

    let cancelledTransfers: CancelledOwnershipTransfer[] = []
    try {
      await tx.documentMetadata.update({
        where: { documentId: args.documentId },
        data: { deletedAt: args.deletedAt }
      })
      // Soft-deleting a document cancels any pending ownership transfer.
      if (args.deletedAt !== null) {
        cancelledTransfers = await cancelPendingOwnershipTransfers(tx, {
          documentId: args.documentId,
          slug: plan.slug,
          title: plan.title ?? null,
          now
        })
      }
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2025'
      ) {
        return { status: 'ok' as const, gone: true as const }
      }
      errorLogger.error?.(
        { err: error, documentId: args.documentId },
        'Error toggling document deletedAt'
      )
      throw handlePrismaError(error)
    }

    const slugsToForget =
      args.deletedAt !== null ? await readDocumentSlugs(tx, args.documentId, plan.slug) : []

    return {
      status: 'ok' as const,
      gone: false as const,
      ownerId: plan.ownerId,
      slug: plan.slug,
      slugsToForget,
      generalAccess: plan.generalAccess,
      isPrivate,
      cancelledTransfers
    }
  })

  if (txResult.status !== 'ok') return txResult
  if (txResult.gone) return { status: 'ok', gone: true }

  if (txResult.slugsToForget.length > 0) {
    void forgetPadCardsForSlugs(txResult.slugsToForget, forgetCards)
  }

  void publish({
    documentId: args.documentId,
    deleted: args.deletedAt !== null,
    ownerId: txResult.ownerId,
    timestamp: now.toISOString()
  })

  if (args.deletedAt === null) {
    await mirror.writeDocumentAccess({
      documentId: args.documentId,
      generalAccess: txResult.generalAccess,
      isPrivate: txResult.isPrivate,
      ownerId: txResult.ownerId,
      isDeleted: false
    })
  }

  return { status: 'ok', gone: false, cancelledTransfers: txResult.cancelledTransfers }
}

export interface GrantDocumentTarget {
  ownerId: string | null
  generalAccess?: GeneralAccess | null
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
}

export interface ExistingDocumentGrant {
  role: DocumentRole
  revokedAt: Date | null
  expiresAt: Date | null
}

export interface SavedDocumentGrant {
  userId: string
  role: DocumentRole
  grantedBy: string
  createdAt: Date
  expiresAt: Date | null
}

type AfterGrantUpsertFn<TResult> = (
  tx: Prisma.TransactionClient,
  saved: SavedDocumentGrant,
  effectiveRole: AllowedEffectiveRole
) => Promise<TResult>

interface DocumentGrantPlanBase<TResult> {
  proceed: true
  doc: GrantDocumentTarget
  role: DocumentRole
  grantedBy: string
  expiresAt?: Date | null
  inviteLinkId?: string
  emailInviteId?: string
  /** DB write inside the same locked transaction after the grant upserts; required when `TResult` is non-void. */
  afterUpsert?: AfterGrantUpsertFn<TResult>
}

export type DocumentGrantPlan<TResult = void> = DocumentGrantPlanBase<TResult> &
  ([TResult] extends [void] ? unknown : { afterUpsert: AfterGrantUpsertFn<TResult> })

export type DocumentGrantOutcome<TResult = void, TAbort = never> =
  | ([TAbort] extends [never] ? never : { status: 'aborted'; value: TAbort })
  | { status: 'grant-limit-exceeded' }
  | {
      status: 'ok'
      saved: SavedDocumentGrant
      effectiveRole: AllowedEffectiveRole
      result: TResult
    }

interface DocumentGrantArgs<TPlan, TAbort> {
  prisma: PrismaClient
  documentId: string
  targetUserId: string
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient,
    now: Date,
    existingGrant: ExistingDocumentGrant | null
  ) => Promise<TPlan | { proceed: false; value: TAbort }>
}

/**
 * Locked single-user grant upsert (`doc-access` before `doc-grant`, ADR-0004).
 * Reads `existingGrant` once under lock, enforces the 200-grant cap, mirrors fail-closed, and seals post-commit.
 */
/* eslint-disable no-redeclare -- TypeScript function overloads */
export function grantDocumentAccess<TResult = void, TAbort = never>(
  args: DocumentGrantArgs<DocumentGrantPlan<TResult>, TAbort>
): Promise<DocumentGrantOutcome<TResult, TAbort>>
export async function grantDocumentAccess(
  args: DocumentGrantArgs<DocumentGrantPlanBase<unknown>, unknown>
): Promise<DocumentGrantOutcome<unknown, unknown>> {
  /* eslint-enable no-redeclare */
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const now = args.now ?? new Date()

  const txResult = await withDocumentGrantLock(
    args.prisma,
    args.documentId,
    args.targetUserId,
    async (tx) => {
      const existingGrant = await tx.documentGrant.findUnique({
        where: {
          documentId_userId: { documentId: args.documentId, userId: args.targetUserId }
        },
        select: { role: true, revokedAt: true, expiresAt: true }
      })

      const plan = await args.prepare(tx, now, existingGrant)
      if (!plan.proceed) return { status: 'aborted' as const, value: plan.value }

      const alreadyActive = activeGrantRole(existingGrant, now) !== null

      if (!alreadyActive) {
        const activeCount = await tx.documentGrant.count({
          where: {
            documentId: args.documentId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
          }
        })
        if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' as const }
      }

      const nextExpiresAt = plan.expiresAt ?? null

      // Fail closed: write Supabase grant mirror BEFORE writing Prisma so 503 rolls back cleanly.
      await mirror.upsertGrant({
        documentId: args.documentId,
        userId: args.targetUserId,
        role: plan.role,
        expiresAt: nextExpiresAt
      })

      const linkRefs = {
        ...(plan.inviteLinkId !== undefined ? { inviteLinkId: plan.inviteLinkId } : {}),
        ...(plan.emailInviteId !== undefined ? { emailInviteId: plan.emailInviteId } : {})
      }

      const saved = await tx.documentGrant.upsert({
        where: {
          documentId_userId: { documentId: args.documentId, userId: args.targetUserId }
        },
        create: {
          documentId: args.documentId,
          userId: args.targetUserId,
          role: plan.role,
          grantedBy: plan.grantedBy,
          expiresAt: nextExpiresAt,
          ...linkRefs
        },
        update: {
          role: plan.role,
          grantedBy: plan.grantedBy,
          revokedAt: null,
          expiresAt: nextExpiresAt,
          ...linkRefs
        },
        select: { userId: true, role: true, grantedBy: true, createdAt: true, expiresAt: true }
      })

      const nextResolution = resolveDocumentAccess(
        plan.doc,
        { userId: args.targetUserId },
        { role: saved.role, revokedAt: null, expiresAt: saved.expiresAt },
        { now }
      )
      const effectiveRole: AllowedEffectiveRole =
        nextResolution.status === 'allow' ? nextResolution.effectiveRole : saved.role

      const result = plan.afterUpsert ? await plan.afterUpsert(tx, saved, effectiveRole) : undefined

      return {
        status: 'ok' as const,
        ownerId: plan.doc.ownerId,
        saved,
        effectiveRole,
        result
      }
    }
  )

  if (txResult.status !== 'ok') return txResult

  void publish({
    documentId: args.documentId,
    action: 'access-changed',
    ownerId: txResult.ownerId,
    userIds: [args.targetUserId],
    readOnly: !hasRoleAtLeast(txResult.effectiveRole, 'edit'),
    timestamp: now.toISOString()
  })

  return {
    status: 'ok',
    saved: txResult.saved,
    effectiveRole: txResult.effectiveRole,
    result: txResult.result
  }
}

export interface DocumentGrantRevokePlan {
  proceed: true
  doc: {
    ownerId: string | null
    slug?: string
    title?: string | null
    generalAccess?: GeneralAccess | null
    isPrivate: boolean
    readOnly: boolean
  }
  selfLeave: boolean
}

export type DocumentGrantRevokeOutcome<TAbort = never> =
  | { status: 'aborted'; value: TAbort }
  | { status: 'grant-not-found' }
  | { status: 'ok'; cancelledTransfers: CancelledOwnershipTransfer[] }

/**
 * Locked single-user grant revocation (`doc-access` before `doc-grant`, ADR-0004).
 * Deletes the grant mirror fail-closed, stamps `left_at`, and publishes a post-commit Live seal.
 */
export async function revokeDocumentAccessGrant<TAbort = never>(args: {
  prisma: PrismaClient
  documentId: string
  targetUserId: string
  targetUserEmail?: string | null
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient,
    now: Date
  ) => Promise<DocumentGrantRevokePlan | { proceed: false; value: TAbort }>
}): Promise<DocumentGrantRevokeOutcome<TAbort>> {
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const stampLeft = args.effects?.stampMembersLeft ?? stampDocumentMembersLeft
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const warnLogger = args.effects?.logger ?? txLogger
  const now = args.now ?? new Date()

  const txResult = await withDocumentGrantLock(
    args.prisma,
    args.documentId,
    args.targetUserId,
    async (tx) => {
      const plan = await args.prepare(tx, now)
      if (!plan.proceed) return { status: 'aborted' as const, value: plan.value }

      const existingGrant = await tx.documentGrant.findUnique({
        where: {
          documentId_userId: { documentId: args.documentId, userId: args.targetUserId }
        },
        select: { revokedAt: true }
      })
      if (!existingGrant || existingGrant.revokedAt != null) {
        return { status: 'grant-not-found' as const }
      }

      // Fail closed: remove Supabase grant mirror BEFORE revoking in Prisma.
      await mirror.deleteGrant({ documentId: args.documentId, userId: args.targetUserId })

      await tx.documentGrant.update({
        where: {
          documentId_userId: { documentId: args.documentId, userId: args.targetUserId }
        },
        data: { revokedAt: now }
      })

      let cancelledTransfers: CancelledOwnershipTransfer[] = []
      // Revoking a target collaborator's access cancels any pending ownership transfer to them,
      // matching both `toUserId` and email-addressed transfers (`toUserId: null`) by verified email.
      if (!plan.selfLeave) {
        const normalizedEmail = args.targetUserEmail?.trim().toLowerCase() || null
        const recipientWhere = normalizedEmail
          ? {
              OR: [
                { toUserId: args.targetUserId },
                { toEmail: { equals: normalizedEmail, mode: 'insensitive' as const } }
              ]
            }
          : { toUserId: args.targetUserId }
        cancelledTransfers = await cancelPendingOwnershipTransfers(tx, {
          documentId: args.documentId,
          slug: plan.doc.slug ?? '',
          title: plan.doc.title ?? null,
          now,
          recipientWhere
        })
      }

      return {
        status: 'ok' as const,
        ownerId: plan.doc.ownerId,
        generalAccess: resolveGeneralAccess(plan.doc),
        selfLeave: plan.selfLeave,
        cancelledTransfers
      }
    }
  )

  if (txResult.status !== 'ok') return txResult

  try {
    await stampLeft({ documentId: args.documentId, userIds: [args.targetUserId], now })
  } catch (err) {
    warnLogger.warn(
      { err, documentId: args.documentId, userId: args.targetUserId },
      'Failed to stamp left_at after grant revocation'
    )
  }

  // Only manager revocations on Invite-only pads emit `4409`; others emit `4410`.
  if (txResult.generalAccess === 'invite' && !txResult.selfLeave) {
    void publish({
      documentId: args.documentId,
      action: 'access-removed',
      ownerId: txResult.ownerId,
      userIds: [args.targetUserId],
      timestamp: now.toISOString()
    })
  } else {
    void publish({
      documentId: args.documentId,
      action: 'access-changed',
      ownerId: txResult.ownerId,
      userIds: [args.targetUserId],
      readOnly:
        txResult.generalAccess === 'invite'
          ? true
          : !hasRoleAtLeast(txResult.generalAccess, 'edit'),
      timestamp: now.toISOString()
    })
  }

  return { status: 'ok', cancelledTransfers: txResult.cancelledTransfers }
}
