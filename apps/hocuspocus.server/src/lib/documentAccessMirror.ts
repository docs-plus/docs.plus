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
  resolveDocumentAccess
} from './documentAccess'
import { AppError } from './errors'
import { logger } from './logger'
import { forgetPadCards } from './padLinkCards'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

const mirrorLogger = logger.child({ service: 'document-access-mirror' })

const GRANT_SYNC_CHUNK_SIZE = 100
const SUPABASE_CHUNK_SIZE = 100
const SUPABASE_PAGE_SIZE = 1000

export const ACCESS_TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const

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

/** Acquires the document-level advisory lock; always acquired before any per-user grant lock (ADR-0004). */
export const lockDocumentAccess = (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  documentId: string
) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-access:${documentId}`}), 0)`

/** Acquires the per-(document, user) advisory lock serializing concurrent grant mutations (ADR-0004). */
export const lockDocumentGrant = (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  documentId: string,
  userId: string
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-grant:${documentId}`}), hashtext(${userId}))`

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
 * Mirrors an owned public `edit` document after creation without failing creation.
 * RLS open/post treats a missing row as live public `edit`, while owner-gated member
 * preview/roster RPCs depend on the row (repaired on the next access mutation or backfill),
 * so failures are logged at `warn` rather than swallowed silently.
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

export interface DocumentAccessGrantMirrorParams {
  documentId: string
  userId: string
  role: DocumentRole
  expiresAt?: Date | null
}

/** Upserts one grant into `public.document_access_grants`, failing closed with 503. */
export const upsertDocumentAccessGrant = async (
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

/** Deletes one grant from `public.document_access_grants`, failing closed with 503. */
export const deleteDocumentAccessGrant = async (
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

/** Upserts a batch of active grants into `public.document_access_grants`, failing closed. */
export const syncDocumentAccessGrants = async (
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

/** Stamps `left_at` on `workspace_members` and `channel_members` for removed collaborators. */
export const stampDocumentMembersLeft = async (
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
  logger?: Pick<Logger, 'warn'>
}

export const resolveMirrorDeps = (overrides?: Partial<AccessMirrorDeps>): AccessMirrorDeps => ({
  writeDocumentAccess: overrides?.writeDocumentAccess ?? writeDocumentAccessMirror,
  upsertGrant: overrides?.upsertGrant ?? upsertDocumentAccessGrant,
  deleteGrant: overrides?.deleteGrant ?? deleteDocumentAccessGrant,
  syncGrants: overrides?.syncGrants ?? syncDocumentAccessGrants
})

/** Revokes active `DocumentInviteLink` rows whose role is at or below the new general-access floor. */
export async function revokeBelowFloorInviteLinks(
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
 * Unified locked cross-DB `generalAccess` transition (ADR-0003 & ADR-0004).
 * Acquires `doc-access` before any per-user `doc-grant` lock, enforces fail-closed mirror
 * ordering (mirror before Postgres on narrowing/invite-only; Postgres + below-floor invite-link
 * revocation before mirror on widening), stamps `left_at` on unkept chat members, forgets pad
 * cards on narrowing, and emits `invite-only` (`4409`/`4410`) or `access-changed` (`4410`).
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

  const txResult = await args.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)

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

    // Public general access target (`edit`, `comment`, `view`).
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
  }, ACCESS_TX_OPTIONS)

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

export interface UpsertGrantInTxArgs {
  doc: {
    documentId: string
    ownerId: string | null
    generalAccess?: GeneralAccess | null
    isPrivate: boolean
    readOnly: boolean
    deletedAt: Date | null
  }
  targetUserId: string
  role: DocumentRole
  grantedBy: string
  now: Date
  inviteLinkId?: string
  emailInviteId?: string
}

export type UpsertGrantInTxResult =
  | { status: 'grant-limit-exceeded' }
  | {
      status: 'ok'
      saved: { userId: string; role: DocumentRole; grantedBy: string; createdAt: Date }
      effectiveRole: AllowedEffectiveRole
    }

/**
 * Enforces the 200-grant cap, mirrors the grant fail-closed to Supabase, and upserts `DocumentGrant`.
 * Callers MUST hold `lockDocumentAccess` followed by `lockDocumentGrant` on the active transaction.
 */
export async function upsertDocumentGrantInTx(
  tx: Prisma.TransactionClient,
  args: UpsertGrantInTxArgs,
  mirror: Pick<AccessMirrorDeps, 'upsertGrant'>
): Promise<UpsertGrantInTxResult> {
  const existingGrant = await tx.documentGrant.findUnique({
    where: {
      documentId_userId: { documentId: args.doc.documentId, userId: args.targetUserId }
    },
    select: { role: true, revokedAt: true, expiresAt: true }
  })
  const alreadyActive = activeGrantRole(existingGrant, args.now) !== null

  if (!alreadyActive) {
    const activeCount = await tx.documentGrant.count({
      where: {
        documentId: args.doc.documentId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: args.now } }]
      }
    })
    if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' }
  }

  // Fail closed: write Supabase grant mirror BEFORE writing Prisma so 503 rolls back cleanly.
  await mirror.upsertGrant({
    documentId: args.doc.documentId,
    userId: args.targetUserId,
    role: args.role,
    expiresAt: null
  })

  const linkRefs = {
    ...(args.inviteLinkId !== undefined ? { inviteLinkId: args.inviteLinkId } : {}),
    ...(args.emailInviteId !== undefined ? { emailInviteId: args.emailInviteId } : {})
  }

  const saved = await tx.documentGrant.upsert({
    where: {
      documentId_userId: { documentId: args.doc.documentId, userId: args.targetUserId }
    },
    create: {
      documentId: args.doc.documentId,
      userId: args.targetUserId,
      role: args.role,
      grantedBy: args.grantedBy,
      ...linkRefs
    },
    update: {
      role: args.role,
      grantedBy: args.grantedBy,
      revokedAt: null,
      expiresAt: null,
      ...linkRefs
    },
    select: { userId: true, role: true, grantedBy: true, createdAt: true }
  })

  const nextResolution = resolveDocumentAccess(
    args.doc,
    { userId: args.targetUserId },
    { role: saved.role, revokedAt: null, expiresAt: null },
    { now: args.now }
  )
  const effectiveRole: AllowedEffectiveRole =
    nextResolution.status === 'allow' ? nextResolution.effectiveRole : saved.role

  return { status: 'ok', saved, effectiveRole }
}

/**
 * Publishes the Live seal after a grant revocation (`DELETE /grants/me` or `DELETE /grants/:userId`).
 * Emits `access-removed` (`4409`) ONLY when a manager revokes access on an `Invite only` pad.
 * Public pads and voluntary `selfLeave` emit `access-changed` (`4410`, with `readOnly: true` on
 * Invite-only self-leave so other open tabs freeze writes and re-auth into terminal eviction).
 */
export function publishGrantRevokedSeal(args: {
  documentId: string
  ownerId: string | null
  targetUserId: string
  generalAccess: GeneralAccess
  selfLeave: boolean
  now: Date
  publish?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
}): void {
  const publish = args.publish ?? publishDocumentAccessEvent
  if (args.generalAccess === 'invite' && !args.selfLeave) {
    void publish({
      documentId: args.documentId,
      action: 'access-removed',
      ownerId: args.ownerId,
      userIds: [args.targetUserId],
      timestamp: args.now.toISOString()
    })
    return
  }

  void publish({
    documentId: args.documentId,
    action: 'access-changed',
    ownerId: args.ownerId,
    userIds: [args.targetUserId],
    readOnly: args.generalAccess === 'invite' ? true : !hasRoleAtLeast(args.generalAccess, 'edit'),
    timestamp: args.now.toISOString()
  })
}
