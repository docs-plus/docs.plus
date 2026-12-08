import type { SupabaseClient } from '@supabase/supabase-js'
import type { Logger } from 'pino'

import type { Prisma, PrismaClient } from '../generated/prisma/client'
import { type DocumentAccessEvent, publishDocumentAccessEvent } from './accessRealtime'
import { chunkIds } from './concurrency'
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
import { AppError, handlePrismaError } from './errors'
import { logger } from './logger'
import { forgetPadCards } from './padLinkCards'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

const mirrorLogger = logger.child({ service: 'document-access-mirror' })

const GRANT_SYNC_CHUNK_SIZE = 100
const SUPABASE_CHUNK_SIZE = 100
const SUPABASE_PAGE_SIZE = 1000

const ACCESS_TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const

const unavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

export const isMirrorUnavailableError = (err: unknown): err is AppError =>
  err instanceof AppError && err.statusCode === 503

const requireClient = (documentId: string, client?: SupabaseClient | null): SupabaseClient => {
  const supabase = client ?? getServiceRoleClient()
  if (!supabase) {
    mirrorLogger.error({ documentId }, 'No service-role client')
    throw unavailable()
  }
  return supabase
}

// Document lock always precedes per-user grant lock (ADR-0004).
const lockDocumentAccess = (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  documentId: string
) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-access:${documentId}`}), 0)`

const lockDocumentGrant = (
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

export interface DocumentAccessMirrorParams {
  documentId: string
  generalAccess?: GeneralAccess
  isPrivate?: boolean
  ownerId: string | null
  isDeleted: boolean
}

/**
 * Mirrors document access, owner, and Trash state into Supabase `public.document_access`.
 * Fails closed with 503 when the client is missing or the upsert errors.
 */
export const writeDocumentAccessMirror = async (
  params: DocumentAccessMirrorParams,
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const generalAccess: GeneralAccess =
    params.generalAccess ?? (params.isPrivate ? 'invite' : 'edit')
  const isPrivate = generalAccess === 'invite'

  const { error } = await supabase.from('document_access').upsert(
    {
      document_id: params.documentId,
      is_private: isPrivate,
      general_access: generalAccess,
      owner_id: params.ownerId,
      is_deleted: params.isDeleted,
      updated_at: new Date().toISOString()
    },
    { onConflict: 'document_id' }
  )
  if (error) {
    mirrorLogger.error({ err: error, documentId: params.documentId }, 'Mirror write failed')
    throw unavailable()
  }
}

/**
 * Mirrors an owned public `edit` doc after creation without failing creation.
 * Logs at `warn` because owner-gated RPCs need the row until repaired.
 */
export const mirrorOwnedDocumentAccessBestEffort = async (
  params: {
    documentId: string
    ownerId: string | null
    writeMirror?: typeof writeDocumentAccessMirror
  },
  client?: SupabaseClient | null
): Promise<void> => {
  if (!params.ownerId) return
  const writer = params.writeMirror ?? writeDocumentAccessMirror
  try {
    await writer(
      {
        documentId: params.documentId,
        generalAccess: 'edit',
        isPrivate: false,
        ownerId: params.ownerId,
        isDeleted: false
      },
      client
    )
  } catch (err) {
    mirrorLogger.warn(
      { err, documentId: params.documentId },
      'Best-effort owned document mirror write skipped'
    )
  }
}

interface DocumentAccessGrantMirrorParams {
  documentId: string
  userId: string
  role: DocumentRole
  expiresAt?: Date | null
}

const upsertDocumentAccessGrant = async (
  params: DocumentAccessGrantMirrorParams,
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const { error } = await supabase.from('document_access_grants').upsert(
    {
      document_id: params.documentId,
      user_id: params.userId,
      role: params.role,
      expires_at: params.expiresAt ? params.expiresAt.toISOString() : null
    },
    { onConflict: 'document_id,user_id' }
  )
  if (error) {
    mirrorLogger.error(
      { err: error, documentId: params.documentId, userId: params.userId },
      'Grant mirror upsert failed'
    )
    throw unavailable()
  }
}

const deleteDocumentAccessGrant = async (
  params: { documentId: string; userId: string },
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const { error } = await supabase
    .from('document_access_grants')
    .delete()
    .eq('document_id', params.documentId)
    .eq('user_id', params.userId)
  if (error) {
    mirrorLogger.error(
      { err: error, documentId: params.documentId, userId: params.userId },
      'Grant mirror delete failed'
    )
    throw unavailable()
  }
}

const syncDocumentAccessGrants = async (
  params: {
    documentId: string
    grants: ReadonlyArray<{ userId: string; role: DocumentRole; expiresAt?: Date | null }>
  },
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  if (params.grants.length === 0) return

  for (const batch of chunkIds(params.grants, GRANT_SYNC_CHUNK_SIZE)) {
    const rows = batch.map((grant) => ({
      document_id: params.documentId,
      user_id: grant.userId,
      role: grant.role,
      expires_at: grant.expiresAt ? grant.expiresAt.toISOString() : null
    }))
    const { error } = await supabase
      .from('document_access_grants')
      .upsert(rows, { onConflict: 'document_id,user_id' })
    if (error) {
      mirrorLogger.error(
        { err: error, documentId: params.documentId, count: batch.length },
        'Grant mirror batch sync failed'
      )
      throw unavailable()
    }
  }
}

const listDocumentChannelIds = async (
  supabase: SupabaseClient,
  documentId: string
): Promise<string[]> => {
  const channelIds: string[] = []
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('channels')
      .select('id')
      .eq('workspace_id', documentId)
      .order('id')
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    const page = (data ?? []) as Array<{ id: string }>
    for (const row of page) channelIds.push(row.id)
    if (page.length < SUPABASE_PAGE_SIZE) return channelIds
  }
}

const listActiveMemberIds = async (
  supabase: SupabaseClient,
  documentId: string,
  channelIds: readonly string[]
): Promise<string[]> => {
  const active = new Set<string>()
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('workspace_members')
      .select('member_id')
      .eq('workspace_id', documentId)
      .is('left_at', null)
      .order('member_id')
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    const page = (data ?? []) as Array<{ member_id: string }>
    for (const row of page) {
      if (row.member_id) active.add(row.member_id)
    }
    if (page.length < SUPABASE_PAGE_SIZE) break
  }

  for (const channelChunk of chunkIds(channelIds, SUPABASE_CHUNK_SIZE)) {
    for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('channel_members')
        .select('member_id')
        .in('channel_id', channelChunk)
        .is('left_at', null)
        .order('id')
        .range(from, from + SUPABASE_PAGE_SIZE - 1)
      if (error) throw error
      const page = (data ?? []) as Array<{ member_id: string }>
      for (const row of page) {
        if (row.member_id) active.add(row.member_id)
      }
      if (page.length < SUPABASE_PAGE_SIZE) break
    }
  }

  return [...active]
}

export type StampMembersLeft = (args: {
  documentId: string
  userIds?: readonly string[]
  keepUserIds?: readonly string[]
  now: Date
}) => Promise<void>

const stampDocumentMembersLeft = async (
  args: Parameters<StampMembersLeft>[0],
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = client ?? getServiceRoleClient()
  if (!supabase) return

  const nowIso = args.now.toISOString()
  const channelIds = await listDocumentChannelIds(supabase, args.documentId)

  let targetIds: string[]
  if (args.userIds) {
    targetIds = [...new Set(args.userIds.filter(isUuid))]
  } else {
    const keepSet = new Set(args.keepUserIds ?? [])
    const activeIds = await listActiveMemberIds(supabase, args.documentId, channelIds)
    targetIds = activeIds.filter((id) => !keepSet.has(id) && isUuid(id))
  }
  if (targetIds.length === 0) return

  for (const userChunk of chunkIds(targetIds, SUPABASE_CHUNK_SIZE)) {
    const { error } = await supabase
      .from('workspace_members')
      .update({ left_at: nowIso })
      .eq('workspace_id', args.documentId)
      .in('member_id', userChunk)
      .is('left_at', null)
    if (error) throw error

    for (const channelChunk of chunkIds(channelIds, SUPABASE_CHUNK_SIZE)) {
      const channelUpdate = await supabase
        .from('channel_members')
        .update({ left_at: nowIso })
        .in('channel_id', channelChunk)
        .in('member_id', userChunk)
        .is('left_at', null)
      if (channelUpdate.error) throw channelUpdate.error
    }
  }
}

export interface AccessMirrorDeps {
  writeDocumentAccess: typeof writeDocumentAccessMirror
  upsertGrant: typeof upsertDocumentAccessGrant
  deleteGrant: typeof deleteDocumentAccessGrant
  syncGrants: typeof syncDocumentAccessGrants
}

export interface AccessTransitionEffects {
  mirror?: Partial<AccessMirrorDeps>
  stampMembersLeft?: StampMembersLeft
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
  forgetPadCards?: (slug: string) => Promise<void>
  logger?: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'error'>>
}

const resolveMirrorDeps = (overrides?: Partial<AccessMirrorDeps>): AccessMirrorDeps => ({
  writeDocumentAccess: overrides?.writeDocumentAccess ?? writeDocumentAccessMirror,
  upsertGrant: overrides?.upsertGrant ?? upsertDocumentAccessGrant,
  deleteGrant: overrides?.deleteGrant ?? deleteDocumentAccessGrant,
  syncGrants: overrides?.syncGrants ?? syncDocumentAccessGrants
})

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

export interface DocumentAccessTransitionPlan<TResult = void> {
  proceed: true
  existed: boolean
  slug: string
  ownerId: string | null
  prevGeneralAccess: GeneralAccess
  nextGeneralAccess: GeneralAccess
  keep?: readonly KeepGrantEntry[]
  grantedBy?: string
  /** Re-sync the Supabase mirror when `generalAccess` is unchanged so retries repair prior drift. */
  repairMirror?: boolean
  /** Optional custom metadata writer; always invoked so `TResult` stays sound even on no-op retries. */
  writeMetadata?: (
    tx: Prisma.TransactionClient,
    flags: { generalAccess: GeneralAccess; isPrivate: boolean; readOnly: boolean }
  ) => Promise<{ result: TResult; slug?: string; ownerId?: string | null }>
}

export type DocumentAccessTransitionOutcome<TResult, TAbort> =
  | { status: 'aborted'; value: TAbort }
  | { status: 'grant-limit-exceeded' }
  | {
      status: 'ok'
      generalAccess: GeneralAccess
      isPrivate: boolean
      readOnly: boolean
      keptUserIds: string[]
      result: TResult
    }

/**
 * Locked cross-DB `generalAccess` transition (ADR-0003 & ADR-0004).
 * Enforces `doc-access` before `doc-grant`, fail-closed mirroring, `left_at`, and Live seals.
 */
export async function transitionDocumentAccess<TResult = void, TAbort = never>(args: {
  prisma: PrismaClient
  documentId: string
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient,
    now: Date
  ) => Promise<DocumentAccessTransitionPlan<TResult> | { proceed: false; value: TAbort }>
}): Promise<DocumentAccessTransitionOutcome<TResult, TAbort>> {
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const stampLeft = args.effects?.stampMembersLeft ?? stampDocumentMembersLeft
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
  const forgetCards = args.effects?.forgetPadCards ?? forgetPadCards
  const warnLogger = args.effects?.logger ?? mirrorLogger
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
      result: TResult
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
      return { result: undefined as TResult, slug: plan.slug, ownerId: plan.ownerId }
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
            grantedBy: grantor
          },
          update: {
            role: entry.role,
            grantedBy: grantor,
            revokedAt: null,
            expiresAt: null
          }
        })
      }

      const written =
        plan.writeMetadata || !plan.existed || generalAccessChanged || keepEntries.length > 0
          ? await writeMeta()
          : { result: undefined as TResult, slug: plan.slug, ownerId: plan.ownerId }

      return {
        status: 'ok' as const,
        kind: 'invite-only' as const,
        existed: plan.existed,
        generalAccessChanged,
        hadKeepWrites: keepEntries.length > 0,
        slug: written.slug,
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
        : { result: undefined as TResult, slug: plan.slug, ownerId: plan.ownerId }

    return {
      status: 'ok' as const,
      kind: 'public' as const,
      existed: plan.existed,
      generalAccessChanged,
      narrowing,
      widening,
      repairMirror: Boolean(plan.repairMirror),
      slug: written.slug,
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
      if (txResult.slug) void forgetCards(txResult.slug)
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

  if (txResult.existed && txResult.narrowing && txResult.slug) void forgetCards(txResult.slug)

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

export interface DocumentDeletionPlan {
  proceed: true
  ownerId: string | null
  slug: string
  generalAccess: GeneralAccess
}

export type DocumentDeletionOutcome<TAbort = never> =
  { status: 'aborted'; value: TAbort } | { status: 'ok'; gone: boolean }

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
  const errorLogger = args.effects?.logger ?? mirrorLogger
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

    try {
      await tx.documentMetadata.update({
        where: { documentId: args.documentId },
        data: { deletedAt: args.deletedAt }
      })
    } catch (error) {
      if ((error as { code?: string }).code === 'P2025') {
        return { status: 'ok' as const, gone: true as const }
      }
      errorLogger.error?.(
        { err: error, documentId: args.documentId },
        'Error toggling document deletedAt'
      )
      throw handlePrismaError(error)
    }

    return {
      status: 'ok' as const,
      gone: false as const,
      ownerId: plan.ownerId,
      slug: plan.slug,
      generalAccess: plan.generalAccess,
      isPrivate
    }
  })

  if (txResult.status !== 'ok') return txResult
  if (txResult.gone) return { status: 'ok', gone: true }

  if (args.deletedAt !== null && txResult.slug) void forgetCards(txResult.slug)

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

  return { status: 'ok', gone: false }
}

export interface GrantDocumentTarget {
  documentId: string
  ownerId: string | null
  generalAccess?: GeneralAccess | null
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
}

export interface SavedDocumentGrant {
  userId: string
  role: DocumentRole
  grantedBy: string
  createdAt: Date
}

export interface DocumentGrantPlan<TResult = void> {
  proceed: true
  doc: GrantDocumentTarget
  role: DocumentRole
  grantedBy: string
  inviteLinkId?: string
  emailInviteId?: string
  /** Optional DB write inside the same locked transaction after the grant upserts. */
  afterUpsert?: (
    tx: Prisma.TransactionClient,
    saved: SavedDocumentGrant,
    effectiveRole: AllowedEffectiveRole
  ) => Promise<TResult>
}

export type DocumentGrantOutcome<TResult = void, TAbort = never> =
  | { status: 'aborted'; value: TAbort }
  | { status: 'grant-limit-exceeded' }
  | {
      status: 'ok'
      saved: SavedDocumentGrant
      effectiveRole: AllowedEffectiveRole
      result: TResult
    }

/**
 * Locked single-user grant upsert (`doc-access` before `doc-grant`, ADR-0004).
 * Enforces the 200-grant cap, fail-closed mirror, and post-commit `access-changed` Live seal.
 */
export async function grantDocumentAccess<TResult = void, TAbort = never>(args: {
  prisma: PrismaClient
  documentId: string
  targetUserId: string
  now?: Date
  effects?: AccessTransitionEffects
  prepare: (
    tx: Prisma.TransactionClient,
    now: Date
  ) => Promise<DocumentGrantPlan<TResult> | { proceed: false; value: TAbort }>
}): Promise<DocumentGrantOutcome<TResult, TAbort>> {
  const mirror = resolveMirrorDeps(args.effects?.mirror)
  const publish = args.effects?.publishAccessEvent ?? publishDocumentAccessEvent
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
          documentId_userId: { documentId: plan.doc.documentId, userId: args.targetUserId }
        },
        select: { role: true, revokedAt: true, expiresAt: true }
      })
      const alreadyActive = activeGrantRole(existingGrant, now) !== null

      if (!alreadyActive) {
        const activeCount = await tx.documentGrant.count({
          where: {
            documentId: plan.doc.documentId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
          }
        })
        if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' as const }
      }

      // Fail closed: write Supabase grant mirror BEFORE writing Prisma so 503 rolls back cleanly.
      await mirror.upsertGrant({
        documentId: plan.doc.documentId,
        userId: args.targetUserId,
        role: plan.role,
        expiresAt: null
      })

      const linkRefs = {
        ...(plan.inviteLinkId !== undefined ? { inviteLinkId: plan.inviteLinkId } : {}),
        ...(plan.emailInviteId !== undefined ? { emailInviteId: plan.emailInviteId } : {})
      }

      const saved = await tx.documentGrant.upsert({
        where: {
          documentId_userId: { documentId: plan.doc.documentId, userId: args.targetUserId }
        },
        create: {
          documentId: plan.doc.documentId,
          userId: args.targetUserId,
          role: plan.role,
          grantedBy: plan.grantedBy,
          ...linkRefs
        },
        update: {
          role: plan.role,
          grantedBy: plan.grantedBy,
          revokedAt: null,
          expiresAt: null,
          ...linkRefs
        },
        select: { userId: true, role: true, grantedBy: true, createdAt: true }
      })

      const nextResolution = resolveDocumentAccess(
        plan.doc,
        { userId: args.targetUserId },
        { role: saved.role, revokedAt: null, expiresAt: null },
        { now }
      )
      const effectiveRole: AllowedEffectiveRole =
        nextResolution.status === 'allow' ? nextResolution.effectiveRole : saved.role

      const result = plan.afterUpsert
        ? await plan.afterUpsert(tx, saved, effectiveRole)
        : (undefined as TResult)

      return {
        status: 'ok' as const,
        documentId: plan.doc.documentId,
        ownerId: plan.doc.ownerId,
        saved,
        effectiveRole,
        result
      }
    }
  )

  if (txResult.status !== 'ok') return txResult

  void publish({
    documentId: txResult.documentId,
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
    documentId: string
    ownerId: string | null
    generalAccess?: GeneralAccess | null
    isPrivate: boolean
    readOnly: boolean
  }
  selfLeave: boolean
}

export type DocumentGrantRevokeOutcome<TAbort = never> =
  { status: 'aborted'; value: TAbort } | { status: 'grant-not-found' } | { status: 'ok' }

/**
 * Locked single-user grant revocation (`doc-access` before `doc-grant`, ADR-0004).
 * Deletes the grant mirror fail-closed, stamps `left_at`, and publishes a post-commit Live seal.
 */
export async function revokeDocumentAccessGrant<TAbort = never>(args: {
  prisma: PrismaClient
  documentId: string
  targetUserId: string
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
  const warnLogger = args.effects?.logger ?? mirrorLogger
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
          documentId_userId: { documentId: plan.doc.documentId, userId: args.targetUserId }
        },
        select: { revokedAt: true }
      })
      if (!existingGrant || existingGrant.revokedAt != null) {
        return { status: 'grant-not-found' as const }
      }

      // Fail closed: remove Supabase grant mirror BEFORE revoking in Prisma.
      await mirror.deleteGrant({ documentId: plan.doc.documentId, userId: args.targetUserId })

      await tx.documentGrant.update({
        where: {
          documentId_userId: { documentId: plan.doc.documentId, userId: args.targetUserId }
        },
        data: { revokedAt: now }
      })

      return {
        status: 'ok' as const,
        documentId: plan.doc.documentId,
        ownerId: plan.doc.ownerId,
        generalAccess: resolveGeneralAccess(plan.doc),
        selfLeave: plan.selfLeave
      }
    }
  )

  if (txResult.status !== 'ok') return txResult

  try {
    await stampLeft({ documentId: txResult.documentId, userIds: [args.targetUserId], now })
  } catch (err) {
    warnLogger.warn(
      { err, documentId: txResult.documentId, userId: args.targetUserId },
      'Failed to stamp left_at after grant revocation'
    )
  }

  // Only manager revocations on Invite-only pads emit `4409`; others emit `4410`.
  if (txResult.generalAccess === 'invite' && !txResult.selfLeave) {
    void publish({
      documentId: txResult.documentId,
      action: 'access-removed',
      ownerId: txResult.ownerId,
      userIds: [args.targetUserId],
      timestamp: now.toISOString()
    })
  } else {
    void publish({
      documentId: txResult.documentId,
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

  return { status: 'ok' }
}
