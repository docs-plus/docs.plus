import type { SupabaseClient } from '@supabase/supabase-js'

import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import { chunkIds } from '../../../lib/concurrency'
import {
  type AgentAccessPolicy,
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  hasRoleAtLeast,
  isDocumentOwner,
  isInviteLinkRoleAboveFloor,
  isOpenDocument,
  type KeepGrantEntry,
  MAX_DOCUMENT_GRANTS,
  requireDocumentManager,
  resolveCallerDocumentAccess,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../../lib/documentAccess'
import {
  ACCESS_TX_OPTIONS,
  type AccessTransitionEffects,
  lockDocumentAccess,
  lockDocumentGrant,
  publishGrantRevokedSeal,
  resolveMirrorDeps,
  stampDocumentMembersLeft,
  transitionDocumentAccess,
  upsertDocumentGrantInTx
} from '../../../lib/documentAccessMirror'
import { AppError } from '../../../lib/errors'
import { getOwnerProfiles, type ProfileLite } from '../../../lib/profiles'
import { getServiceRoleClient } from '../../../lib/supabase'
import { isUuid } from '../../../lib/uuid'
import { buildInviteUrl, isUsableInviteSecret, signInviteLinkToken } from '../domain/inviteTokens'
import { canManageGrants, canSeeGrantEmails, canSeeVisitors } from '../domain/sharingPolicy'
import {
  type DocumentEditorPerson,
  type DocumentGrantPerson,
  type DocumentInviteLinkView,
  type DocumentLastEdit,
  type DocumentSharingPeopleResult,
  type GetUserEmails,
  type GetWorkspaceMembers,
  type InitDeps,
  type InviteLinkRole,
  type MatchedEmailUser,
  type PendingEmailInviteView,
  type SharingDirectory,
  type WorkspaceMemberVisitRow
} from '../types'

const SUPABASE_CHUNK_SIZE = 100
const MEMBERS_PAGE_SIZE = 1000
const DAY_MS = 86_400_000
const BOUNCE_SUPPRESSION_WINDOW_DAYS = 90

const escapeIlike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`)

const serviceUnavailable = (message: string) => new AppError(message, 503, 'SERVICE_UNAVAILABLE')

const parseTimestampMs = (iso: string): number => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/** Reads active workspace members by exact-case `workspace_id` through the service role. */
export const defaultGetWorkspaceMembers: GetWorkspaceMembers = async (documentId) => {
  const client = getServiceRoleClient()
  if (!client) throw serviceUnavailable('Document people are unavailable')

  const rows: WorkspaceMemberVisitRow[] = []
  for (let from = 0; ; from += MEMBERS_PAGE_SIZE) {
    const { data, error } = await client
      .from('workspace_members')
      .select('member_id, created_at, updated_at')
      .eq('workspace_id', documentId)
      .is('left_at', null)
      .order('member_id')
      .range(from, from + MEMBERS_PAGE_SIZE - 1)
    if (error) throw serviceUnavailable('Document people are unavailable')

    const page = (data ?? []) as WorkspaceMemberVisitRow[]
    rows.push(...page)
    if (page.length < MEMBERS_PAGE_SIZE) return rows
  }
}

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

/**
 * Looks up non-deleted, confirmed, non-anonymous accounts by lowercase email (ADR-0005).
 * Fails closed with 503 on directory or Supabase Auth errors.
 */
export const defaultLookupUsersByEmail = async (
  emails: readonly string[],
  client?: SupabaseClient | null
): Promise<Map<string, MatchedEmailUser>> => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const matched = new Map<string, MatchedEmailUser>()
  if (normalized.length === 0) return matched

  const supabase = client !== undefined ? client : getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('User directory is unavailable')

  const lookups = await Promise.all(
    normalized.map(async (target) => {
      const { data, error } = await supabase
        .from('users')
        .select('id, email, deleted_at, email_reenabled_at')
        .ilike('email', escapeIlike(target))
        .is('deleted_at', null)
        .limit(5)
      if (error) throw serviceUnavailable('User lookup failed')
      const exact = (
        (data ?? []) as Array<{
          id: string
          email: string
          deleted_at: string | null
          email_reenabled_at: string | null
        }>
      ).find((row) => row.email.trim().toLowerCase() === target && row.deleted_at == null)
      if (!exact) return null

      // ADR-0005: only confirmed, non-anonymous auth accounts with a matching email receive
      // instant DocumentGrant rows; unconfirmed accounts receive a pending email invite instead.
      let authResult: Awaited<ReturnType<typeof supabase.auth.admin.getUserById>>
      try {
        authResult = await supabase.auth.admin.getUserById(exact.id)
      } catch {
        throw serviceUnavailable('User verification failed')
      }
      if (authResult.error) {
        if (authResult.error.status === 404) return null
        throw serviceUnavailable('User verification failed')
      }

      const authUser = authResult.data?.user as
        | {
            email?: string | null
            email_confirmed_at?: string | null
            is_anonymous?: boolean
            app_metadata?: Record<string, unknown>
          }
        | null
        | undefined
      if (!authUser) return null
      const isAnon =
        authUser.is_anonymous === true || authUser.app_metadata?.provider === 'anonymous'
      if (isAnon || !authUser.email_confirmed_at) return null
      if (authUser.email?.trim().toLowerCase() !== target) return null

      return { target, user: exact }
    })
  )

  for (const hit of lookups) {
    if (!hit) continue
    matched.set(hit.target, {
      id: hit.user.id,
      email: hit.user.email,
      emailReenabledAt: hit.user.email_reenabled_at
    })
  }
  return matched
}

/**
 * Checks hard bounces and complaints in `public.email_bounces` (90-day window, honoring
 * `users.email_reenabled_at`, matching SQL `internal.is_email_suppressed`). Fails closed on error.
 */
export const defaultGetSuppressedEmails = async (
  emails: readonly string[],
  matchedUsers: ReadonlyMap<string, MatchedEmailUser>,
  now: Date,
  client?: SupabaseClient | null
): Promise<Set<string>> => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const suppressed = new Set<string>()
  if (normalized.length === 0) return suppressed

  const supabase = client !== undefined ? client : getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Email suppression check is unavailable')

  const cutoffIso = new Date(now.getTime() - BOUNCE_SUPPRESSION_WINDOW_DAYS * DAY_MS).toISOString()
  const { data, error } = await supabase
    .from('email_bounces')
    .select('email, created_at')
    .in('email', normalized)
    .in('bounce_type', ['hard', 'complaint'])
    .gt('created_at', cutoffIso)

  if (error) throw serviceUnavailable('Email suppression lookup failed')

  const bounceRows = (data ?? []) as Array<{ email: string; created_at: string }>
  if (bounceRows.length === 0) return suppressed

  const reenabledByEmail = new Map<string, string | null>()
  for (const [email, user] of matchedUsers) {
    reenabledByEmail.set(email.trim().toLowerCase(), user.emailReenabledAt)
  }

  // Resolve `email_reenabled_at` for bounced addresses absent from `matchedUsers`
  // (e.g. unconfirmed accounts or resend flows) so admin bounce re-enable is always honored.
  const unlookedUpBounced = [
    ...new Set(
      bounceRows
        .map((row) => row.email.trim().toLowerCase())
        .filter((key) => !reenabledByEmail.has(key))
    )
  ]
  if (unlookedUpBounced.length > 0) {
    const reenableRows = await Promise.all(
      unlookedUpBounced.map(async (target) => {
        const { data: userRows, error: userErr } = await supabase
          .from('users')
          .select('email, deleted_at, email_reenabled_at')
          .ilike('email', escapeIlike(target))
          .is('deleted_at', null)
          .limit(5)
        if (userErr) throw serviceUnavailable('Email suppression lookup failed')
        const exact = (
          (userRows ?? []) as Array<{
            email: string
            deleted_at: string | null
            email_reenabled_at: string | null
          }>
        ).find((row) => row.email.trim().toLowerCase() === target && row.deleted_at == null)
        return { target, reenabledAt: exact?.email_reenabled_at ?? null }
      })
    )
    for (const entry of reenableRows) {
      reenabledByEmail.set(entry.target, entry.reenabledAt)
    }
  }

  for (const row of bounceRows) {
    const key = row.email.trim().toLowerCase()
    const reenabledAt = reenabledByEmail.get(key)
    if (reenabledAt && Date.parse(row.created_at) <= Date.parse(reenabledAt)) continue
    suppressed.add(key)
  }
  return suppressed
}

export const resolveSharingDirectory = (
  overrides?: Partial<SharingDirectory>
): SharingDirectory => ({
  getProfiles: overrides?.getProfiles ?? getOwnerProfiles,
  getWorkspaceMembers: overrides?.getWorkspaceMembers ?? defaultGetWorkspaceMembers,
  getUserEmails: overrides?.getUserEmails ?? defaultGetUserEmails,
  lookupUsersByEmail: overrides?.lookupUsersByEmail ?? defaultLookupUsersByEmail,
  getSuppressedEmails: overrides?.getSuppressedEmails ?? defaultGetSuppressedEmails
})

const sharingTransitionEffects = (deps: InitDeps): AccessTransitionEffects => ({
  mirror: deps.mirror,
  stampMembersLeft: deps.stampMembersLeft,
  publishAccessEvent: deps.publishAccessEvent,
  forgetPadCards: deps.forgetPadCards,
  logger: deps.logger
})

const loadProfilesMap = async (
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

  const resolution = await resolveCallerDocumentAccess(
    deps.prisma,
    doc.documentId,
    doc,
    { userId: args.requesterId, isAnonymous: args.isAnonymous },
    { want: 'full-resolution', now }
  )
  if (resolution.status === 'not-found') return { status: 'not-found' }
  if (resolution.status === 'unavailable') return { status: 'unavailable' }
  if (resolution.status === 'sign-in-required' || resolution.status === 'denied') {
    return { status: 'private-denied', access: resolution.status }
  }

  const directory = resolveSharingDirectory(deps.directory)
  const includeVisitors = canSeeVisitors(resolution.effectiveRole)
  const includeEmails = canSeeGrantEmails(resolution.effectiveRole)
  const includeManagerInvites = canManageGrants(resolution.effectiveRole)

  const [editorRows, memberRows, grantRows, inviteLinkRows, pendingInviteRows] = await Promise.all([
    deps.prisma.documentEditor.findMany({
      where: { documentId: doc.documentId },
      select: { userId: true, lastEditAt: true },
      orderBy: [{ lastEditAt: 'desc' }, { userId: 'asc' }]
    }),
    directory.getWorkspaceMembers(doc.documentId),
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

  // Re-sort defensively in case a caller or test mock returns rows unsorted.
  const sortedEditors = [...editorRows].sort(
    (a, b) => b.lastEditAt.getTime() - a.lastEditAt.getTime() || a.userId.localeCompare(b.userId)
  )
  const editorTimeById = new Map<string, Date>()
  for (const row of sortedEditors) {
    const existing = editorTimeById.get(row.userId)
    if (!existing || row.lastEditAt.getTime() > existing.getTime()) {
      editorTimeById.set(row.userId, row.lastEditAt)
    }
  }

  const editorIdSet = new Set<string>()
  const editorEntries: Array<{ userId: string; lastEditAt: Date | null; isOwner: boolean }> = []
  if (doc.ownerId) {
    editorIdSet.add(doc.ownerId)
    editorEntries.push({
      userId: doc.ownerId,
      lastEditAt: editorTimeById.get(doc.ownerId) ?? null,
      isOwner: true
    })
  }
  for (const row of sortedEditors) {
    if (editorIdSet.has(row.userId)) continue
    editorIdSet.add(row.userId)
    editorEntries.push({ userId: row.userId, lastEditAt: row.lastEditAt, isOwner: false })
  }

  const visitorSeenById = new Map<string, string>()
  for (const member of memberRows) {
    if (!member.member_id || editorIdSet.has(member.member_id)) continue
    const lastSeenAt = member.updated_at ?? member.created_at
    const prev = visitorSeenById.get(member.member_id)
    if (!prev || parseTimestampMs(lastSeenAt) > parseTimestampMs(prev)) {
      visitorSeenById.set(member.member_id, lastSeenAt)
    }
  }
  const visitorEntries = [...visitorSeenById.entries()]
    .map(([userId, lastSeenAt]) => ({ userId, lastSeenAt }))
    .sort(
      (a, b) =>
        parseTimestampMs(b.lastSeenAt) - parseTimestampMs(a.lastSeenAt) ||
        a.userId.localeCompare(b.userId)
    )

  const grantUserIds = grantRows.map((row) => row.userId)
  const allProfileIds = [
    ...editorEntries.map((entry) => entry.userId),
    ...(includeVisitors ? visitorEntries.map((visitor) => visitor.userId) : []),
    ...grantUserIds
  ]

  // Single deduplicated profile fetch across editors, owner-visible visitors, and grants.
  const [profileById, emailById] = await Promise.all([
    loadProfilesMap(allProfileIds, directory.getProfiles),
    includeEmails
      ? directory.getUserEmails(grantUserIds)
      : Promise.resolve(new Map<string, string | null>())
  ])

  const newestEdit = sortedEditors[0] ?? null
  const lastEdit: DocumentLastEdit | null = newestEdit
    ? {
        userId: newestEdit.userId,
        profile: profileById.get(newestEdit.userId) ?? null,
        lastEditAt: newestEdit.lastEditAt.toISOString()
      }
    : null

  const editors: DocumentEditorPerson[] = editorEntries.map((entry) => ({
    userId: entry.userId,
    profile: profileById.get(entry.userId) ?? null,
    lastEditAt: entry.lastEditAt ? entry.lastEditAt.toISOString() : null,
    isOwner: entry.isOwner
  }))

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
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      effectiveRole
    }
  })

  const inviteSecret = deps.inviteLinkSecret
  const appUrl = deps.appUrl ?? 'https://docs.plus'
  const inviteLinks: DocumentInviteLinkView[] | undefined = includeManagerInvites
    ? inviteLinkRows.flatMap((row) => {
        if (row.role === 'full' || !isUsableInviteSecret(inviteSecret)) return []
        const role: InviteLinkRole = row.role
        if (!isInviteLinkRoleAboveFloor(role, resolution.generalAccess)) return []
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
      lastEdit,
      editors,
      visitorCount: visitorEntries.length,
      ...(includeVisitors
        ? {
            visitors: visitorEntries.map((visitor) => ({
              userId: visitor.userId,
              profile: profileById.get(visitor.userId) ?? null,
              lastSeenAt: visitor.lastSeenAt
            }))
          }
        : {}),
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
  const outcome = await transitionDocumentAccess<
    void,
    { status: 'not-found' | 'open-document' | 'forbidden' }
  >({
    prisma: deps.prisma,
    documentId: args.documentId,
    now: (deps.now ?? (() => new Date()))(),
    effects: sharingTransitionEffects(deps),
    prepare: async (tx) => {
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
      if (!doc || doc.deletedAt) return { proceed: false, value: { status: 'not-found' } }
      if (isOpenDocument(doc)) return { proceed: false, value: { status: 'open-document' } }
      if (!isDocumentOwner(doc, args.requesterId)) {
        return { proceed: false, value: { status: 'forbidden' } }
      }

      return {
        proceed: true,
        existed: true,
        slug: doc.slug,
        ownerId: doc.ownerId,
        prevGeneralAccess: resolveGeneralAccess(doc),
        nextGeneralAccess: args.generalAccess,
        repairMirror: true
      }
    }
  })

  if (outcome.status === 'aborted') return outcome.value
  if (outcome.status === 'grant-limit-exceeded') return { status: 'forbidden' }

  return {
    status: 'ok',
    data: {
      documentId: args.documentId,
      generalAccess: outcome.generalAccess,
      isPrivate: outcome.isPrivate,
      readOnly: outcome.readOnly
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
  const outcome = await transitionDocumentAccess<
    void,
    { status: 'not-found' | 'open-document' | 'forbidden' }
  >({
    prisma: deps.prisma,
    documentId: args.documentId,
    now: (deps.now ?? (() => new Date()))(),
    effects: sharingTransitionEffects(deps),
    prepare: async (tx) => {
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
      if (!doc || doc.deletedAt) return { proceed: false, value: { status: 'not-found' } }
      if (isOpenDocument(doc)) return { proceed: false, value: { status: 'open-document' } }
      if (!isDocumentOwner(doc, args.requesterId)) {
        return { proceed: false, value: { status: 'forbidden' } }
      }

      return {
        proceed: true,
        existed: true,
        slug: doc.slug,
        ownerId: doc.ownerId,
        prevGeneralAccess: resolveGeneralAccess(doc),
        nextGeneralAccess: 'invite',
        keep: args.keep,
        grantedBy: args.requesterId,
        repairMirror: true
      }
    }
  })

  if (outcome.status === 'aborted') return outcome.value
  if (outcome.status === 'grant-limit-exceeded') return { status: 'grant-limit-exceeded' }

  return {
    status: 'ok',
    data: {
      documentId: args.documentId,
      generalAccess: 'invite',
      isPrivate: true,
      readOnly: false,
      keptUserIds: outcome.keptUserIds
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

    const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
    if (gate.status !== 'ok') return gate
    const doc = gate.doc

    if (doc.ownerId === args.targetUserId) return { status: 'owner-immutable' as const }

    const upserted = await upsertDocumentGrantInTx(
      tx,
      {
        doc,
        targetUserId: args.targetUserId,
        role: args.role,
        grantedBy: args.requesterId,
        now
      },
      mirror
    )
    if (upserted.status !== 'ok') return upserted

    return {
      status: 'ok' as const,
      ownerId: doc.ownerId,
      data: {
        documentId: doc.documentId,
        userId: upserted.saved.userId,
        role: upserted.saved.role,
        effectiveRole: upserted.effectiveRole,
        grantedBy: upserted.saved.grantedBy,
        createdAt: upserted.saved.createdAt.toISOString()
      }
    }
  }, ACCESS_TX_OPTIONS)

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
  const stampLeft = deps.stampMembersLeft ?? stampDocumentMembersLeft
  const now = (deps.now ?? (() => new Date()))()

  const txResult = await deps.prisma.$transaction(async (tx) => {
    // ADR-0004 global lock order: doc-access BEFORE doc-grant prevents resurrection races
    // with concurrent invite-only transitions and stale generalAccess reads.
    await lockDocumentAccess(tx, args.documentId)
    await lockDocumentGrant(tx, args.documentId, args.targetUserId)

    let doc: {
      documentId: string
      ownerId: string | null
      generalAccess: GeneralAccess
      isPrivate: boolean
      readOnly: boolean
      deletedAt: Date | null
    }

    if (args.selfLeave) {
      const found = await tx.documentMetadata.findUnique({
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
      if (!found || found.deletedAt) return { status: 'not-found' as const }
      doc = found
    } else {
      const gate = await requireDocumentManager(tx, args.documentId, args.requesterId, now)
      if (gate.status !== 'ok') return gate
      doc = gate.doc
    }

    if (doc.ownerId === args.targetUserId) return { status: 'owner-immutable' as const }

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

    return {
      status: 'ok' as const,
      ownerId: doc.ownerId,
      generalAccess: resolveGeneralAccess(doc)
    }
  }, ACCESS_TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult

  try {
    await stampLeft({ documentId: args.documentId, userIds: [args.targetUserId], now })
  } catch (err) {
    deps.logger.warn(
      { err, documentId: args.documentId, userId: args.targetUserId },
      'Failed to stamp left_at after grant revocation'
    )
  }

  publishGrantRevokedSeal({
    documentId: args.documentId,
    ownerId: txResult.ownerId,
    targetUserId: args.targetUserId,
    generalAccess: txResult.generalAccess,
    selfLeave: args.selfLeave,
    now,
    publish: deps.publishAccessEvent
  })

  return {
    status: 'ok',
    data: { documentId: args.documentId, userId: args.targetUserId, revoked: true }
  }
}

export type UpdateDocumentSettingsOutcome =
  | { status: 'ok'; data: { agentAccessPolicy: AgentAccessPolicy } }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'forbidden' }

export async function updateDocumentSettings(
  deps: InitDeps,
  args: { documentId: string; requesterId: string; agentAccessPolicy: AgentAccessPolicy }
): Promise<UpdateDocumentSettingsOutcome> {
  const doc = await deps.prisma.documentMetadata.findUnique({
    where: { documentId: args.documentId },
    select: { documentId: true, ownerId: true, deletedAt: true }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (isOpenDocument(doc)) return { status: 'open-document' }
  if (!isDocumentOwner(doc, args.requesterId)) return { status: 'forbidden' }

  const updated = await deps.prisma.documentMetadata.update({
    where: { documentId: doc.documentId },
    data: { agentAccessPolicy: args.agentAccessPolicy },
    select: { agentAccessPolicy: true }
  })
  return { status: 'ok', data: { agentAccessPolicy: updated.agentAccessPolicy } }
}
