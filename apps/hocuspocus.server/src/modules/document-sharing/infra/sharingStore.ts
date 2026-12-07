import type { SupabaseClient } from '@supabase/supabase-js'

import {
  getWorkspaceMembers,
  loadEditorsAndVisitors
} from '../../../api/services/documentPeople.service'
import type { Prisma } from '../../../generated/prisma/client'
import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import { chunkIds } from '../../../lib/concurrency'
import {
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  isAccessNarrowing,
  loadCallerDocumentGrant,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import {
  deleteDocumentAccessGrant,
  syncDocumentAccessGrants,
  upsertDocumentAccessGrant,
  writeDocumentAccessMirror
} from '../../../lib/documentAccessMirror'
import { AppError } from '../../../lib/errors'
import { isDocumentOwner, isOpenDocument } from '../../../lib/ownerAccess'
import { forgetPadCards } from '../../../lib/padLinkCards'
import { getOwnerProfiles, type ProfileLite } from '../../../lib/profiles'
import { getServiceRoleClient } from '../../../lib/supabase'
import { isUuid } from '../../../lib/uuid'
import { buildInviteUrl, isUsableInviteSecret, signInviteLinkToken } from '../domain/inviteTokens'
import {
  canChangeGeneralAccess,
  canManageGrants,
  canSeeGrantEmails,
  canSeeVisitors,
  planInviteOnlyGrants
} from '../domain/sharingPolicy'
import {
  type AgentAccessPolicy,
  type DocumentGrantPerson,
  type DocumentInviteLinkView,
  type DocumentSharingPeopleResult,
  type GetUserEmails,
  type InitDeps,
  type InviteLinkRole,
  type KeepGrantEntry,
  MAX_DOCUMENT_GRANTS,
  type PendingEmailInviteView,
  type SharingMirrorDeps,
  type StampMembersLeft
} from '../types'

const SUPABASE_CHUNK_SIZE = 100
const SUPABASE_PAGE_SIZE = 1000
export const TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const

/** Acquires the document-level advisory lock; always acquired before any per-user grant lock. */
export const lockDocumentAccess = (tx: Prisma.TransactionClient, documentId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-access:${documentId}`}), 0)`

/** Acquires the per-(document, user) advisory lock serializing concurrent grant mutations. */
export const lockDocumentGrant = (
  tx: Prisma.TransactionClient,
  documentId: string,
  userId: string
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doc-grant:${documentId}`}), hashtext(${userId}))`

export const resolveMirrorDeps = (overrides?: Partial<SharingMirrorDeps>): SharingMirrorDeps => ({
  writeDocumentAccess: overrides?.writeDocumentAccess ?? writeDocumentAccessMirror,
  upsertGrant: overrides?.upsertGrant ?? upsertDocumentAccessGrant,
  deleteGrant: overrides?.deleteGrant ?? deleteDocumentAccessGrant,
  syncGrants: overrides?.syncGrants ?? syncDocumentAccessGrants
})

/** Reads user emails from `public.users` via service role; fail-soft so outages drop emails only. */
export const defaultGetUserEmails: GetUserEmails = async (userIds) => {
  const validIds = [...new Set(userIds.filter(isUuid))]
  const emails = new Map<string, string | null>()
  if (validIds.length === 0) return emails
  const supabase = getServiceRoleClient()
  if (!supabase) return emails

  for (const chunk of chunkIds(validIds, SUPABASE_CHUNK_SIZE)) {
    const { data, error } = await supabase.from('users').select('id, email').in('id', chunk)
    if (error) continue
    for (const row of (data ?? []) as Array<{ id: string; email: string | null }>) {
      emails.set(row.id, row.email ?? null)
    }
  }
  return emails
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

/** Stamps `left_at` on `workspace_members` and `channel_members` for removed collaborators. */
export const defaultStampMembersLeft: StampMembersLeft = async (args) => {
  const supabase = getServiceRoleClient()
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

export const loadProfilesMap = async (
  userIds: string[],
  fetchProfiles: typeof getOwnerProfiles
): Promise<Map<string, ProfileLite>> => {
  const validIds = [...new Set(userIds.filter(isUuid))]
  const map = new Map<string, ProfileLite>()
  for (const chunk of chunkIds(validIds, SUPABASE_CHUNK_SIZE)) {
    const rows = await fetchProfiles(chunk)
    for (const row of rows) map.set(row.id, row)
  }
  return map
}

export type ReadDocumentPeopleOutcome =
  | { status: 'ok'; data: DocumentSharingPeopleResult }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'private-denied'; access: 'sign-in-required' | 'denied' }

export async function readDocumentPeople(
  deps: InitDeps,
  args: { documentId: string; requesterId: string; isAnonymous: boolean }
): Promise<ReadDocumentPeopleOutcome> {
  const now = (deps.now ?? (() => new Date()))()
  const doc = await deps.prisma.documentMetadata.findUnique({
    where: { documentId: args.documentId },
    select: {
      documentId: true,
      ownerId: true,
      generalAccess: true,
      agentAccessPolicy: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }

  const caller = { userId: args.requesterId, isAnonymous: args.isAnonymous }
  const grantLookup = await loadCallerDocumentGrant(
    deps.prisma,
    doc.documentId,
    caller,
    doc.ownerId
  )
  const resolution = resolveDocumentAccess(doc, caller, grantLookup.ok ? grantLookup.grant : null, {
    now,
    grantLookupFailed: !grantLookup.ok
  })

  if (resolution.status === 'not-found') return { status: 'not-found' }
  if (resolution.status === 'unavailable') return { status: 'unavailable' }
  if (resolution.status === 'sign-in-required' || resolution.status === 'denied') {
    return { status: 'private-denied', access: resolution.status }
  }

  const fetchProfiles = deps.getOwnerProfiles ?? getOwnerProfiles
  const fetchMembers = deps.getWorkspaceMembers ?? getWorkspaceMembers
  const fetchEmails = deps.getUserEmails ?? defaultGetUserEmails
  const includeVisitors = canSeeVisitors(resolution.effectiveRole)
  const includeEmails = canSeeGrantEmails(resolution.effectiveRole)
  const includeManagerInvites = canManageGrants(resolution.effectiveRole)

  const [people, grantRows, inviteLinkRows, pendingInviteRows] = await Promise.all([
    loadEditorsAndVisitors(
      deps.prisma,
      { documentId: doc.documentId, ownerId: doc.ownerId, includeVisitors },
      { getOwnerProfiles: fetchProfiles, getWorkspaceMembers: fetchMembers }
    ),
    deps.prisma.documentGrant.findMany({
      where: {
        documentId: doc.documentId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
      },
      select: { userId: true, role: true, grantedBy: true, createdAt: true, expiresAt: true },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      take: MAX_DOCUMENT_GRANTS
    }),
    includeManagerInvites
      ? deps.prisma.documentInviteLink.findMany({
          where: {
            documentId: doc.documentId,
            revokedAt: null,
            expiresAt: { gt: now }
          },
          select: { id: true, role: true, expiresAt: true, useCount: true },
          orderBy: { createdAt: 'asc' }
        })
      : Promise.resolve([]),
    includeManagerInvites
      ? deps.prisma.documentEmailInvite.findMany({
          where: {
            documentId: doc.documentId,
            acceptedAt: null,
            revokedAt: null,
            expiresAt: { gt: now }
          },
          select: {
            id: true,
            email: true,
            role: true,
            note: true,
            expiresAt: true,
            createdAt: true
          },
          orderBy: { createdAt: 'asc' }
        })
      : Promise.resolve([])
  ])

  const grantUserIds = grantRows.map((row) => row.userId)
  const [profileById, emailById] = await Promise.all([
    loadProfilesMap(grantUserIds, fetchProfiles),
    includeEmails ? fetchEmails(grantUserIds) : Promise.resolve(new Map<string, string | null>())
  ])

  const grants: DocumentGrantPerson[] = grantRows.map((row) => {
    const resolved = resolveDocumentAccess(
      doc,
      { userId: row.userId },
      { role: row.role, revokedAt: null, expiresAt: row.expiresAt },
      { now }
    )
    const effectiveRole: AllowedEffectiveRole =
      resolved.status === 'allow' ? resolved.effectiveRole : row.role
    return {
      userId: row.userId,
      role: row.role,
      ...(includeEmails ? { email: emailById.get(row.userId) ?? null } : {}),
      profile: profileById.get(row.userId) ?? null,
      grantedBy: row.grantedBy,
      createdAt: row.createdAt.toISOString(),
      effectiveRole
    }
  })

  const inviteSecret = deps.inviteLinkSecret
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const inviteLinks: DocumentInviteLinkView[] | undefined = includeManagerInvites
    ? inviteLinkRows.flatMap((row) => {
        if (row.role === 'full' || !isUsableInviteSecret(inviteSecret)) return []
        const role: InviteLinkRole = row.role
        return [
          {
            id: row.id,
            role,
            expiresAt: row.expiresAt.toISOString(),
            url: buildInviteUrl(appUrl, signInviteLinkToken(row.id, inviteSecret)),
            useCount: row.useCount
          }
        ]
      })
    : undefined

  const pendingEmailInvites: PendingEmailInviteView[] | undefined = includeManagerInvites
    ? pendingInviteRows.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        note: row.note,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString()
      }))
    : undefined

  const agentAccessPolicy: AgentAccessPolicy = doc.agentAccessPolicy ?? 'owner_only'

  return {
    status: 'ok',
    data: {
      ...people,
      generalAccess: resolution.generalAccess,
      agentAccessPolicy,
      effectiveRole: resolution.effectiveRole,
      grants,
      ...(includeManagerInvites ? { inviteLinks, pendingEmailInvites } : {})
    }
  }
}

export type UpdateGeneralAccessOutcome =
  | {
      status: 'ok'
      data: {
        documentId: string
        generalAccess: GeneralAccess
        isPrivate: boolean
        readOnly: boolean
      }
    }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'forbidden' }

export async function updateGeneralAccess(
  deps: InitDeps,
  args: { documentId: string; requesterId: string; generalAccess: 'edit' | 'comment' | 'view' }
): Promise<UpdateGeneralAccessOutcome> {
  const mirror = resolveMirrorDeps(deps.mirror)
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const forgetCards = deps.forgetPadCards ?? forgetPadCards
  const now = (deps.now ?? (() => new Date()))()

  const doc = await deps.prisma.documentMetadata.findUnique({
    where: { documentId: args.documentId },
    select: {
      documentId: true,
      slug: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (isOpenDocument(doc)) return { status: 'open-document' }

  const role = isDocumentOwner(doc, args.requesterId) ? 'owner' : 'none'
  if (!canChangeGeneralAccess(role)) return { status: 'forbidden' }

  const prevGeneralAccess = resolveGeneralAccess(doc)
  const nextGeneralAccess = args.generalAccess
  const nextFlags = generalAccessToLegacyFlags(nextGeneralAccess)
  const narrowing = isAccessNarrowing(prevGeneralAccess, nextGeneralAccess)

  // Narrowing writes mirror before Postgres; widening writes Postgres before mirror.
  if (narrowing) {
    await mirror.writeDocumentAccess({
      documentId: doc.documentId,
      generalAccess: nextGeneralAccess,
      isPrivate: nextFlags.isPrivate,
      ownerId: doc.ownerId,
      isDeleted: false
    })
  }

  await deps.prisma.documentMetadata.update({
    where: { documentId: doc.documentId },
    data: {
      generalAccess: nextGeneralAccess,
      isPrivate: nextFlags.isPrivate,
      readOnly: nextFlags.readOnly
    }
  })

  if (!narrowing) {
    await mirror.writeDocumentAccess({
      documentId: doc.documentId,
      generalAccess: nextGeneralAccess,
      isPrivate: nextFlags.isPrivate,
      ownerId: doc.ownerId,
      isDeleted: false
    })
  }

  if (narrowing) void forgetCards(doc.slug)

  if (prevGeneralAccess !== nextGeneralAccess) {
    void publish({
      documentId: doc.documentId,
      action: 'access-changed',
      generalAccess: nextGeneralAccess,
      isPrivate: nextFlags.isPrivate,
      readOnly: nextFlags.readOnly,
      ownerId: doc.ownerId,
      timestamp: now.toISOString()
    })
  }

  return {
    status: 'ok',
    data: {
      documentId: doc.documentId,
      generalAccess: nextGeneralAccess,
      isPrivate: nextFlags.isPrivate,
      readOnly: nextFlags.readOnly
    }
  }
}

export type InviteOnlyOutcome =
  | {
      status: 'ok'
      data: {
        documentId: string
        generalAccess: 'invite'
        isPrivate: true
        readOnly: false
        keptUserIds: string[]
      }
    }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'forbidden' }
  | { status: 'grant-limit-exceeded' }

export async function transitionToInviteOnly(
  deps: InitDeps,
  args: { documentId: string; requesterId: string; keep: readonly KeepGrantEntry[] }
): Promise<InviteOnlyOutcome> {
  const mirror = resolveMirrorDeps(deps.mirror)
  const stampLeft = deps.stampMembersLeft ?? defaultStampMembersLeft
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const forgetCards = deps.forgetPadCards ?? forgetPadCards
  const now = (deps.now ?? (() => new Date()))()

  const txResult = await deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, args.documentId)

    const doc = await tx.documentMetadata.findUnique({
      where: { documentId: args.documentId },
      select: {
        documentId: true,
        slug: true,
        ownerId: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true,
        deletedAt: true
      }
    })
    if (!doc || doc.deletedAt) return { status: 'not-found' as const }
    if (isOpenDocument(doc)) return { status: 'open-document' as const }
    if (!isDocumentOwner(doc, args.requesterId)) return { status: 'forbidden' as const }

    const prevGeneralAccess = resolveGeneralAccess(doc)
    const existingActiveGrants = await tx.documentGrant.findMany({
      where: {
        documentId: doc.documentId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
      },
      select: { userId: true, role: true, expiresAt: true }
    })

    const plan = planInviteOnlyGrants({
      existingActiveGrants,
      keep: args.keep,
      ownerId: doc.ownerId,
      prevGeneralAccess,
      now
    })
    if (!plan.ok) return { status: 'grant-limit-exceeded' as const }

    // Lock affected grants in sorted order to serialize against concurrent revokes.
    const sortedUpsertUserIds = plan.upserts.map((entry) => entry.userId).sort()
    for (const userId of sortedUpsertUserIds) {
      await lockDocumentGrant(tx, doc.documentId, userId)
    }

    // Fail-closed order: grant mirror -> document_access mirror -> Prisma writes.
    await mirror.syncGrants({ documentId: doc.documentId, grants: plan.merged })
    await mirror.writeDocumentAccess({
      documentId: doc.documentId,
      generalAccess: 'invite',
      isPrivate: true,
      ownerId: doc.ownerId,
      isDeleted: false
    })

    for (const entry of plan.upserts) {
      await tx.documentGrant.upsert({
        where: { documentId_userId: { documentId: doc.documentId, userId: entry.userId } },
        create: {
          documentId: doc.documentId,
          userId: entry.userId,
          role: entry.role,
          grantedBy: args.requesterId
        },
        update: {
          role: entry.role,
          grantedBy: args.requesterId,
          revokedAt: null,
          expiresAt: null
        }
      })
    }

    await tx.documentMetadata.update({
      where: { documentId: doc.documentId },
      data: { generalAccess: 'invite', isPrivate: true, readOnly: false }
    })

    return {
      status: 'ok' as const,
      doc,
      keptUserIds: plan.keptUserIds,
      changedUserIds: plan.changedUserIds
    }
  }, TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult

  const keepWithOwner = txResult.doc.ownerId
    ? [txResult.doc.ownerId, ...txResult.keptUserIds]
    : txResult.keptUserIds

  try {
    await stampLeft({ documentId: txResult.doc.documentId, keepUserIds: keepWithOwner, now })
  } catch (err) {
    deps.logger.warn(
      { err, documentId: txResult.doc.documentId },
      'Failed to stamp left_at for unkept members after invite-only transition'
    )
  }

  void forgetCards(txResult.doc.slug)

  void publish({
    documentId: txResult.doc.documentId,
    action: 'invite-only',
    generalAccess: 'invite',
    isPrivate: true,
    readOnly: false,
    ownerId: txResult.doc.ownerId,
    keptUserIds: txResult.keptUserIds,
    changedUserIds: txResult.changedUserIds,
    timestamp: now.toISOString()
  })

  return {
    status: 'ok',
    data: {
      documentId: txResult.doc.documentId,
      generalAccess: 'invite',
      isPrivate: true,
      readOnly: false,
      keptUserIds: txResult.keptUserIds
    }
  }
}

export type UpsertGrantOutcome =
  | {
      status: 'ok'
      data: {
        documentId: string
        userId: string
        role: DocumentRole
        effectiveRole: AllowedEffectiveRole
        grantedBy: string
        createdAt: string
      }
    }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }
  | { status: 'owner-immutable' }
  | { status: 'grant-limit-exceeded' }

export async function upsertDocumentGrant(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    targetUserId: string
    role: DocumentRole
  }
): Promise<UpsertGrantOutcome> {
  const mirror = resolveMirrorDeps(deps.mirror)
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const now = (deps.now ?? (() => new Date()))()

  const txResult = await deps.prisma.$transaction(async (tx) => {
    // Acquire doc lock before per-user lock to enforce the 200-grant cap deadlock-free.
    await lockDocumentAccess(tx, args.documentId)
    await lockDocumentGrant(tx, args.documentId, args.targetUserId)

    const doc = await tx.documentMetadata.findUnique({
      where: { documentId: args.documentId },
      select: {
        documentId: true,
        ownerId: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true,
        deletedAt: true
      }
    })
    if (!doc || doc.deletedAt) return { status: 'not-found' as const }
    if (isOpenDocument(doc)) return { status: 'open-document' as const }

    const caller = { userId: args.requesterId }
    const callerGrantLookup = await loadCallerDocumentGrant(tx, doc.documentId, caller, doc.ownerId)
    const callerResolution = resolveDocumentAccess(
      doc,
      caller,
      callerGrantLookup.ok ? callerGrantLookup.grant : null,
      { now, grantLookupFailed: !callerGrantLookup.ok }
    )
    if (callerResolution.status === 'unavailable') return { status: 'unavailable' as const }
    if (callerResolution.status !== 'allow' || !canManageGrants(callerResolution.effectiveRole)) {
      return { status: 'forbidden' as const }
    }

    if (doc.ownerId === args.targetUserId) return { status: 'owner-immutable' as const }

    const existingGrant = await tx.documentGrant.findUnique({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.targetUserId } },
      select: { revokedAt: true, expiresAt: true }
    })
    const alreadyActive =
      existingGrant != null &&
      existingGrant.revokedAt == null &&
      (existingGrant.expiresAt == null || existingGrant.expiresAt.getTime() > now.getTime())

    if (!alreadyActive) {
      const activeCount = await tx.documentGrant.count({
        where: {
          documentId: doc.documentId,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        }
      })
      if (activeCount >= MAX_DOCUMENT_GRANTS) return { status: 'grant-limit-exceeded' as const }
    }

    // Fail closed: mirror to Supabase before writing Prisma so failures roll back cleanly.
    await mirror.upsertGrant({
      documentId: doc.documentId,
      userId: args.targetUserId,
      role: args.role,
      expiresAt: null
    })

    const saved = await tx.documentGrant.upsert({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.targetUserId } },
      create: {
        documentId: doc.documentId,
        userId: args.targetUserId,
        role: args.role,
        grantedBy: args.requesterId
      },
      update: {
        role: args.role,
        grantedBy: args.requesterId,
        revokedAt: null,
        expiresAt: null
      },
      select: { userId: true, role: true, grantedBy: true, createdAt: true }
    })

    const nextResolution = resolveDocumentAccess(
      doc,
      { userId: args.targetUserId },
      { role: saved.role, revokedAt: null, expiresAt: null },
      { now }
    )
    const effectiveRole: AllowedEffectiveRole =
      nextResolution.status === 'allow' ? nextResolution.effectiveRole : saved.role

    return {
      status: 'ok' as const,
      ownerId: doc.ownerId,
      data: {
        documentId: doc.documentId,
        userId: saved.userId,
        role: saved.role,
        effectiveRole,
        grantedBy: saved.grantedBy,
        createdAt: saved.createdAt.toISOString()
      }
    }
  }, TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult

  void publish({
    documentId: args.documentId,
    action: 'access-changed',
    ownerId: txResult.ownerId,
    userIds: [args.targetUserId],
    readOnly: !hasRoleAtLeast(txResult.data.effectiveRole, 'edit'),
    timestamp: now.toISOString()
  })

  return { status: 'ok', data: txResult.data }
}

export type RevokeGrantOutcome =
  | { status: 'ok'; data: { documentId: string; userId: string; revoked: true } }
  | { status: 'not-found' }
  | { status: 'grant-not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }
  | { status: 'owner-immutable' }

export async function revokeDocumentGrant(
  deps: InitDeps,
  args: {
    documentId: string
    requesterId: string
    targetUserId: string
    selfLeave: boolean
  }
): Promise<RevokeGrantOutcome> {
  const mirror = resolveMirrorDeps(deps.mirror)
  const stampLeft = deps.stampMembersLeft ?? defaultStampMembersLeft
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  const now = (deps.now ?? (() => new Date()))()

  const txResult = await deps.prisma.$transaction(async (tx) => {
    await lockDocumentGrant(tx, args.documentId, args.targetUserId)

    const doc = await tx.documentMetadata.findUnique({
      where: { documentId: args.documentId },
      select: {
        documentId: true,
        ownerId: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true,
        deletedAt: true
      }
    })
    if (!doc || doc.deletedAt) return { status: 'not-found' as const }

    if (doc.ownerId === args.targetUserId) return { status: 'owner-immutable' as const }

    if (!args.selfLeave) {
      if (isOpenDocument(doc)) return { status: 'open-document' as const }
      const caller = { userId: args.requesterId }
      const callerGrantLookup = await loadCallerDocumentGrant(
        tx,
        doc.documentId,
        caller,
        doc.ownerId
      )
      const callerResolution = resolveDocumentAccess(
        doc,
        caller,
        callerGrantLookup.ok ? callerGrantLookup.grant : null,
        { now, grantLookupFailed: !callerGrantLookup.ok }
      )
      if (callerResolution.status === 'unavailable') return { status: 'unavailable' as const }
      if (callerResolution.status !== 'allow' || !canManageGrants(callerResolution.effectiveRole)) {
        return { status: 'forbidden' as const }
      }
    }

    const existingGrant = await tx.documentGrant.findUnique({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.targetUserId } },
      select: { revokedAt: true }
    })
    if (!existingGrant || existingGrant.revokedAt != null) {
      return { status: 'grant-not-found' as const }
    }

    // Fail closed: remove Supabase grant mirror BEFORE revoking in Prisma.
    await mirror.deleteGrant({ documentId: doc.documentId, userId: args.targetUserId })

    await tx.documentGrant.update({
      where: { documentId_userId: { documentId: doc.documentId, userId: args.targetUserId } },
      data: { revokedAt: now }
    })

    return { status: 'ok' as const, ownerId: doc.ownerId }
  }, TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult

  try {
    await stampLeft({ documentId: args.documentId, userIds: [args.targetUserId], now })
  } catch (err) {
    deps.logger.warn(
      { err, documentId: args.documentId, userId: args.targetUserId },
      'Failed to stamp left_at after grant revocation'
    )
  }

  void publish({
    documentId: args.documentId,
    action: 'access-removed',
    ownerId: txResult.ownerId,
    userIds: [args.targetUserId],
    timestamp: now.toISOString()
  })

  return {
    status: 'ok',
    data: { documentId: args.documentId, userId: args.targetUserId, revoked: true }
  }
}

export const isMirrorUnavailableError = (err: unknown): err is AppError =>
  err instanceof AppError && err.statusCode === 503
