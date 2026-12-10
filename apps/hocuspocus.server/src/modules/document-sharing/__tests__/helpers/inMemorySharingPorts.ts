import { randomUUID } from 'node:crypto'

import type { DocumentAccessEvent } from '../../../../lib/accessRealtime'
import {
  activeGrantRole,
  type AgentAccessPolicy,
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  inviteLinkRolesAtOrBelowFloor,
  isAccessNarrowing,
  isDocumentOwner,
  isInviteLinkRoleAboveFloor,
  isOpenDocument,
  MAX_DOCUMENT_GRANTS,
  planInviteOnlyGrants,
  resolveDocumentAccess,
  resolveGeneralAccess
} from '../../../../lib/documentAccess'
import { AppError } from '../../../../lib/errors'
import type { ProfileLite } from '../../../../lib/profiles'
import type { DocumentInviteEmailRequest } from '../../../../types/email.types'
import {
  canManageGrants,
  decideEmailRedeem,
  decideLinkRedeem,
  INVITE_RATE_LIMIT_SPECS
} from '../../domain/sharingPolicy'
import {
  type ActiveInviteLinkRecord,
  type ConsumeInviteRateLimit,
  type DocumentEditorRow,
  EMAIL_INVITE_TTL_DAYS,
  INVITE_LINK_DEFAULT_EXPIRY_DAYS,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  type InviteRateLimitBucket,
  type ManagerGateError,
  type MatchedEmailUser,
  MAX_PENDING_EMAIL_INVITES,
  type OwnerGateError,
  type SharingDirectoryPort,
  type SharingStorePort,
  type WorkspaceMemberVisitRow
} from '../../types'

const DAY_MS = 86_400_000
const mirrorUnavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

export interface InMemoryDocument {
  documentId: string
  slug: string
  title: string | null
  ownerId: string | null
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
}

export interface InMemoryGrant {
  documentId: string
  userId: string
  role: DocumentRole
  grantedBy: string
  inviteLinkId: string | null
  emailInviteId: string | null
  revokedAt: Date | null
  expiresAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface InMemoryInviteLink {
  id: string
  documentId: string
  role: DocumentRole
  createdBy: string
  createdAt: Date
  expiresAt: Date
  revokedAt: Date | null
  useCount: number
}

export interface InMemoryEmailInvite {
  id: string
  documentId: string
  email: string
  role: DocumentRole
  invitedBy: string
  note: string | null
  expiresAt: Date
  acceptedAt: Date | null
  acceptedByUserId: string | null
  revokedAt: Date | null
  createdAt: Date
}

export interface InMemorySharingPortsOptions {
  documentId: string
  slug?: string
  title?: string | null
  ownerId?: string | null
  generalAccess?: GeneralAccess
  agentAccessPolicy?: AgentAccessPolicy
  deletedAt?: Date | null
  purged?: boolean
  grants?: Array<{
    userId: string
    role: DocumentRole
    revokedAt?: Date | null
    expiresAt?: Date | null
  }>
  editorRows?: DocumentEditorRow[]
  links?: InMemoryInviteLink[]
  emailInvites?: InMemoryEmailInvite[]
  workspaceMembers?: WorkspaceMemberVisitRow[]
  membersError?: Error
  profileBuilder?: (userId: string) => ProfileLite
  emailForUserId?: (userId: string) => string | null
  matchedUsers?: MatchedEmailUser[]
  suppressedEmails?: string[]
  invalidEmails?: string[]
  onValidateEmails?: (emails: readonly string[]) => Promise<void> | void
  onCheckSuppressed?: (
    emails: readonly string[],
    matchedUsers: ReadonlyMap<string, MatchedEmailUser>
  ) => Promise<void> | void
  failEnqueueEmailFor?: (request: DocumentInviteEmailRequest) => boolean
  failMirrorWrite?: boolean
  failMirrorUpsert?: boolean
  failMirrorDelete?: boolean
  failMirrorSync?: boolean
  now?: () => Date
}

/**
 * Typed in-memory `SharingStorePort` + `SharingDirectoryPort` + ADR-0005 rate limiter test adapter.
 * Reuses the real domain policies so route tests exercise full sharing behavior with zero fake Prisma.
 */
export function createInMemorySharingPorts(options: InMemorySharingPortsOptions) {
  const initialNow = (options.now ?? (() => new Date('2026-12-07T12:00:00.000Z')))()
  const generalAccess = options.generalAccess ?? 'edit'

  const doc: InMemoryDocument = {
    documentId: options.documentId,
    slug: options.slug ?? 'team-spec',
    title: options.title === undefined ? 'Team Spec' : options.title,
    ownerId: options.ownerId === undefined ? null : options.ownerId,
    generalAccess,
    agentAccessPolicy: options.agentAccessPolicy ?? 'owner_only',
    ...generalAccessToLegacyFlags(generalAccess),
    deletedAt: options.deletedAt ?? null
  }
  let purged = options.purged ?? false

  const grants = new Map<string, InMemoryGrant>(
    (options.grants ?? []).map((g) => [
      g.userId,
      {
        documentId: doc.documentId,
        userId: g.userId,
        role: g.role,
        grantedBy: doc.ownerId ?? g.userId,
        inviteLinkId: null,
        emailInviteId: null,
        revokedAt: g.revokedAt ?? null,
        expiresAt: g.expiresAt ?? null,
        createdAt: initialNow,
        updatedAt: initialNow
      }
    ])
  )
  const links = new Map<string, InMemoryInviteLink>(
    (options.links ?? []).map((l) => [l.id, { ...l }])
  )
  const emailInvites = new Map<string, InMemoryEmailInvite>(
    (options.emailInvites ?? []).map((e) => [e.id, { ...e }])
  )
  const matchedMap = new Map((options.matchedUsers ?? []).map((u) => [u.email.toLowerCase(), u]))
  const suppressedSet = new Set((options.suppressedEmails ?? []).map((e) => e.toLowerCase()))
  const invalidSet = new Set((options.invalidEmails ?? []).map((e) => e.toLowerCase()))

  const events: string[] = []
  const publishedEvents: DocumentAccessEvent[] = []
  const forgottenSlugs: string[] = []
  const stampedLeft: Array<{ userIds?: readonly string[]; keepUserIds?: readonly string[] }> = []
  const requestedProfileBatches: string[][] = []
  const revokedLinkRoles: InviteLinkRole[][] = []
  const queuedEmails: Array<{ request: DocumentInviteEmailRequest; jobId?: string }> = []
  const mirrorUpserts: Array<{ documentId: string; userId: string; role: DocumentRole }> = []
  const revokeCalls: Array<{
    documentId: string
    requesterId: string
    targetUserId: string
    selfLeave: boolean
  }> = []
  const extendCalls: Array<{ documentId: string; inviteId: string; requesterId: string }> = []

  const activeGrants = (now: Date) =>
    [...grants.values()].filter((g) => activeGrantRole(g, now) !== null)
  const isOpenPending = (e: InMemoryEmailInvite, now: Date, requireUnexpired = true) =>
    e.documentId === doc.documentId &&
    e.acceptedAt == null &&
    e.revokedAt == null &&
    (!requireUnexpired || e.expiresAt.getTime() > now.getTime())

  const requireOwned = (documentId: string, requesterId: string): OwnerGateError | null => {
    if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
    if (isOpenDocument(doc)) return { status: 'open-document' }
    return isDocumentOwner(doc, requesterId) ? null : { status: 'forbidden' }
  }

  const requireManager = (
    documentId: string,
    requesterId: string,
    now: Date
  ): ManagerGateError | null => {
    if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
    if (isOpenDocument(doc)) return { status: 'open-document' }
    const res = resolveDocumentAccess(
      doc,
      { userId: requesterId },
      grants.get(requesterId) ?? null,
      {
        now
      }
    )
    return res.status === 'allow' && hasRoleAtLeast(res.effectiveRole, 'full')
      ? null
      : { status: 'forbidden' }
  }

  const requireLinkGate = (
    documentId: string,
    requesterId: string,
    role: InviteLinkRole,
    now: Date
  ) =>
    requireManager(documentId, requesterId, now) ??
    (isInviteLinkRoleAboveFloor(role, resolveGeneralAccess(doc))
      ? null
      : ({ status: 'role-not-above-floor' } as const))

  const mintLink = (
    role: InviteLinkRole,
    createdBy: string,
    expiryDays: InviteLinkExpiryDays | undefined,
    now: Date
  ): ActiveInviteLinkRecord => {
    const created: InMemoryInviteLink = {
      id: randomUUID(),
      documentId: doc.documentId,
      role,
      createdBy,
      createdAt: now,
      expiresAt: new Date(now.getTime() + (expiryDays ?? INVITE_LINK_DEFAULT_EXPIRY_DAYS) * DAY_MS),
      revokedAt: null,
      useCount: 0
    }
    links.set(created.id, created)
    return { id: created.id, role, expiresAt: created.expiresAt, useCount: created.useCount }
  }

  const withPendingInvite = <T>(
    args: {
      documentId: string
      inviteId: string
      requesterId: string
      now: Date
      requireUnexpired: boolean
    },
    fn: (invite: InMemoryEmailInvite) => T
  ): T | ManagerGateError | { status: 'invite-not-found' } => {
    const gate = requireManager(args.documentId, args.requesterId, args.now)
    if (gate) return gate
    const invite = emailInvites.get(args.inviteId)
    if (!invite || !isOpenPending(invite, args.now, args.requireUnexpired)) {
      return { status: 'invite-not-found' }
    }
    return fn(invite)
  }

  const upsertGrantInternal = (args: {
    targetUserId: string
    role: DocumentRole
    grantedBy: string
    inviteLinkId?: string
    emailInviteId?: string
    now: Date
  }):
    | { status: 'grant-limit-exceeded' }
    | { status: 'ok'; saved: InMemoryGrant; effectiveRole: AllowedEffectiveRole } => {
    const existing = grants.get(args.targetUserId) ?? null
    if (
      activeGrantRole(existing, args.now) === null &&
      activeGrants(args.now).length >= MAX_DOCUMENT_GRANTS
    ) {
      return { status: 'grant-limit-exceeded' }
    }

    events.push(`mirror:grant.upsert:${args.targetUserId}`)
    if (options.failMirrorUpsert) throw mirrorUnavailable()
    mirrorUpserts.push({ documentId: doc.documentId, userId: args.targetUserId, role: args.role })

    events.push(`store:grant.upsert:${args.targetUserId}`)
    const saved: InMemoryGrant = {
      documentId: doc.documentId,
      userId: args.targetUserId,
      role: args.role,
      grantedBy: args.grantedBy,
      inviteLinkId: args.inviteLinkId ?? existing?.inviteLinkId ?? null,
      emailInviteId: args.emailInviteId ?? existing?.emailInviteId ?? null,
      revokedAt: null,
      expiresAt: null,
      createdAt: existing?.createdAt ?? args.now,
      updatedAt: args.now
    }
    grants.set(args.targetUserId, saved)

    const nextRes = resolveDocumentAccess(
      doc,
      { userId: args.targetUserId },
      { role: saved.role, revokedAt: null, expiresAt: null },
      { now: args.now }
    )
    const effectiveRole: AllowedEffectiveRole =
      nextRes.status === 'allow' ? nextRes.effectiveRole : saved.role

    events.push('ws:access-changed')
    publishedEvents.push({
      documentId: doc.documentId,
      action: 'access-changed',
      ownerId: doc.ownerId,
      userIds: [args.targetUserId],
      readOnly: !hasRoleAtLeast(effectiveRole, 'edit'),
      timestamp: args.now.toISOString()
    })
    return { status: 'ok', saved, effectiveRole }
  }

  const store: SharingStorePort = {
    readPeopleSnapshot: async ({ documentId, requesterId, isAnonymous, now }) => {
      if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
      const res = resolveDocumentAccess(
        doc,
        { userId: requesterId, isAnonymous },
        grants.get(requesterId) ?? null,
        { now }
      )
      if (res.status === 'not-found' || res.status === 'unavailable') return res
      if (res.status !== 'allow') return { status: 'private-denied', access: res.status }

      const isManager = canManageGrants(res.effectiveRole)
      return {
        status: 'ok',
        doc: { ...doc },
        generalAccess: res.generalAccess,
        effectiveRole: res.effectiveRole,
        editors: options.editorRows ?? [],
        grants: activeGrants(now).slice(0, MAX_DOCUMENT_GRANTS),
        ...(isManager
          ? {
              inviteLinks: [...links.values()].filter(
                (l) => l.documentId === doc.documentId && l.revokedAt == null && l.expiresAt > now
              ),
              pendingEmailInvites: [...emailInvites.values()].filter((e) => isOpenPending(e, now))
            }
          : {})
      }
    },

    updateGeneralAccess: async ({ documentId, requesterId, generalAccess: nextAccess, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied

      const prev = resolveGeneralAccess(doc)
      const narrowing = isAccessNarrowing(prev, nextAccess)
      const widening = !narrowing && prev !== nextAccess
      if (narrowing) {
        events.push(`mirror:doc:${nextAccess}`)
        if (options.failMirrorWrite) throw mirrorUnavailable()
      }
      if (widening) {
        const belowFloor = inviteLinkRolesAtOrBelowFloor(nextAccess)
        if (belowFloor.length > 0) {
          revokedLinkRoles.push(belowFloor)
          events.push(`store:links.revoke:${belowFloor.join(',')}`)
          for (const l of links.values()) {
            if (l.revokedAt == null && belowFloor.includes(l.role as InviteLinkRole))
              l.revokedAt = now
          }
        }
      }

      const flags = generalAccessToLegacyFlags(nextAccess)
      events.push('store:metadata.update')
      Object.assign(doc, { generalAccess: nextAccess, ...flags })
      if (!narrowing) {
        events.push(`mirror:doc:${nextAccess}`)
        if (options.failMirrorWrite) throw mirrorUnavailable()
      }
      if (narrowing && doc.slug) {
        events.push(`cards:forget:${doc.slug}`)
        forgottenSlugs.push(doc.slug)
      }
      if (prev !== nextAccess) {
        events.push('ws:access-changed')
        publishedEvents.push({
          documentId: doc.documentId,
          action: 'access-changed',
          generalAccess: nextAccess,
          isPrivate: false,
          readOnly: flags.readOnly,
          ownerId: doc.ownerId,
          timestamp: now.toISOString()
        })
      }
      return {
        status: 'ok',
        data: { documentId: doc.documentId, generalAccess: nextAccess, ...flags }
      }
    },

    transitionToInviteOnly: async ({ documentId, requesterId, keep, now }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied

      const prev = resolveGeneralAccess(doc)
      const plan = planInviteOnlyGrants({
        existingActiveGrants: activeGrants(now),
        keep,
        ownerId: doc.ownerId,
        prevGeneralAccess: prev,
        now
      })
      if (!plan.ok) return { status: 'grant-limit-exceeded' }

      events.push('mirror:grants.sync')
      if (options.failMirrorSync) throw mirrorUnavailable()
      events.push('mirror:doc:invite')
      if (options.failMirrorWrite) throw mirrorUnavailable()

      for (const entry of plan.upserts) {
        const prevGrant = grants.get(entry.userId)
        grants.set(entry.userId, {
          documentId: doc.documentId,
          userId: entry.userId,
          role: entry.role,
          grantedBy: requesterId,
          inviteLinkId: prevGrant?.inviteLinkId ?? null,
          emailInviteId: prevGrant?.emailInviteId ?? null,
          revokedAt: null,
          expiresAt: null,
          createdAt: prevGrant?.createdAt ?? now,
          updatedAt: now
        })
      }
      events.push('store:metadata.update')
      Object.assign(doc, { generalAccess: 'invite', isPrivate: true, readOnly: false })

      if (prev !== 'invite' || keep.length > 0) {
        events.push('supabase:stampLeft')
        stampedLeft.push({
          keepUserIds: doc.ownerId ? [doc.ownerId, ...plan.keptUserIds] : plan.keptUserIds
        })
        if (doc.slug) {
          events.push(`cards:forget:${doc.slug}`)
          forgottenSlugs.push(doc.slug)
        }
        events.push('ws:invite-only')
        publishedEvents.push({
          documentId: doc.documentId,
          action: 'invite-only',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          ownerId: doc.ownerId,
          keptUserIds: plan.keptUserIds,
          changedUserIds: plan.changedUserIds,
          timestamp: now.toISOString()
        })
      }
      return {
        status: 'ok',
        data: {
          documentId: doc.documentId,
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          keptUserIds: plan.keptUserIds
        }
      }
    },

    upsertGrant: async ({ documentId, requesterId, targetUserId, role, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      if (doc.ownerId === targetUserId) return { status: 'owner-immutable' }
      const res = upsertGrantInternal({ targetUserId, role, grantedBy: requesterId, now })
      if (res.status !== 'ok') return res
      return {
        status: 'ok',
        data: {
          documentId: doc.documentId,
          userId: res.saved.userId,
          role: res.saved.role,
          effectiveRole: res.effectiveRole,
          grantedBy: res.saved.grantedBy,
          createdAt: res.saved.createdAt.toISOString()
        }
      }
    },

    revokeGrant: async ({ documentId, requesterId, targetUserId, selfLeave, now }) => {
      revokeCalls.push({ documentId, requesterId, targetUserId, selfLeave })
      if (selfLeave) {
        if (documentId !== doc.documentId || doc.deletedAt) return { status: 'not-found' }
      } else {
        const gate = requireManager(documentId, requesterId, now)
        if (gate) return gate
      }
      if (doc.ownerId === targetUserId) return { status: 'owner-immutable' }
      const existing = grants.get(targetUserId)
      if (!existing || existing.revokedAt != null) return { status: 'grant-not-found' }

      events.push(`mirror:grant.delete:${targetUserId}`)
      if (options.failMirrorDelete) throw mirrorUnavailable()
      events.push(`store:grant.revoke:${targetUserId}`)
      existing.revokedAt = now
      existing.updatedAt = now
      events.push('supabase:stampLeft')
      stampedLeft.push({ userIds: [targetUserId] })

      const access = resolveGeneralAccess(doc)
      const isEvict = access === 'invite' && !selfLeave
      events.push(isEvict ? 'ws:access-removed' : 'ws:access-changed')
      publishedEvents.push(
        isEvict
          ? {
              documentId: doc.documentId,
              action: 'access-removed',
              ownerId: doc.ownerId,
              userIds: [targetUserId],
              timestamp: now.toISOString()
            }
          : {
              documentId: doc.documentId,
              action: 'access-changed',
              ownerId: doc.ownerId,
              userIds: [targetUserId],
              readOnly: access === 'invite' ? true : !hasRoleAtLeast(access, 'edit'),
              timestamp: now.toISOString()
            }
      )
      return {
        status: 'ok',
        data: { documentId: doc.documentId, userId: targetUserId, revoked: true }
      }
    },

    updateDocumentSettings: async ({ documentId, requesterId, agentAccessPolicy }) => {
      const denied = requireOwned(documentId, requesterId)
      if (denied) return denied
      doc.agentAccessPolicy = agentAccessPolicy
      return { status: 'ok', data: { agentAccessPolicy } }
    },

    checkManagerAccess: async ({ documentId, requesterId, now }) =>
      requireManager(documentId, requesterId, now) ?? { status: 'ok', doc: { ...doc } },

    createOrGetInviteLink: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      const existing = [...links.values()].find((l) => l.role === role && l.revokedAt == null)
      if (existing && existing.expiresAt > now) {
        if (expiryDays !== undefined)
          existing.expiresAt = new Date(now.getTime() + expiryDays * DAY_MS)
        return { status: 'ok', link: { ...existing, role } }
      }
      if (existing) existing.revokedAt = now
      return { status: 'ok', link: mintLink(role, requesterId, expiryDays, now) }
    },

    updateInviteLinkExpiry: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      const existing = [...links.values()].find(
        (l) => l.role === role && l.revokedAt == null && l.expiresAt > now
      )
      if (!existing) return { status: 'link-not-found' }
      existing.expiresAt = new Date(now.getTime() + expiryDays * DAY_MS)
      return { status: 'ok', link: { ...existing, role } }
    },

    resetInviteLink: async ({ documentId, requesterId, role, expiryDays, now }) => {
      const gate = requireLinkGate(documentId, requesterId, role, now)
      if (gate) return gate
      for (const l of links.values()) if (l.role === role && l.revokedAt == null) l.revokedAt = now
      return { status: 'ok', link: mintLink(role, requesterId, expiryDays, now) }
    },

    readInviteForPreview: async (verified) => {
      if (verified.kind === 'link') {
        const link = links.get(verified.id)
        return link ? { kind: 'link', ...link, metadata: { ...doc }, purged } : null
      }
      const invite = emailInvites.get(verified.id)
      return invite ? { kind: 'email', ...invite, metadata: { ...doc }, purged } : null
    },

    redeemInvite: async ({ verified, callerId, callerEmail, confirmMismatch, now }) => {
      const existingGrant = grants.get(callerId) ?? null
      if (verified.kind === 'link') {
        const link = links.get(verified.id) ?? null
        const decision = decideLinkRedeem({
          link,
          metadata: link ? { ...doc } : null,
          purged,
          callerId,
          existingGrant,
          now
        })
        if (decision.action === 'abort') return decision.outcome
        const upserted = upsertGrantInternal({
          targetUserId: callerId,
          role: decision.role,
          grantedBy: decision.grantedBy,
          inviteLinkId: decision.inviteLinkId,
          now
        })
        if (upserted.status !== 'ok') return upserted
        const stored = links.get(decision.inviteLinkId)
        if (stored) stored.useCount += 1
        return {
          status: 'ok',
          data: {
            status: 'granted',
            documentId: decision.doc.documentId,
            slug: decision.doc.slug,
            role: decision.role
          }
        }
      }

      const invite = emailInvites.get(verified.id) ?? null
      const decision = decideEmailRedeem({
        invite,
        metadata: invite ? { ...doc } : null,
        purged,
        callerId,
        callerEmail,
        confirmMismatch,
        existingGrant,
        now
      })
      if (decision.action === 'abort') return decision.outcome
      if (decision.action === 'accept-already-granted') {
        const stored = emailInvites.get(decision.inviteId)
        if (stored) Object.assign(stored, { acceptedAt: now, acceptedByUserId: callerId })
        return decision.outcome
      }
      const upserted = upsertGrantInternal({
        targetUserId: callerId,
        role: decision.role,
        grantedBy: decision.grantedBy,
        emailInviteId: decision.emailInviteId,
        now
      })
      if (upserted.status !== 'ok') return upserted
      const stored = emailInvites.get(decision.emailInviteId)
      if (stored) Object.assign(stored, { acceptedAt: now, acceptedByUserId: callerId })
      return {
        status: 'ok',
        data: {
          status: 'granted',
          documentId: decision.doc.documentId,
          slug: decision.doc.slug,
          role: decision.role
        }
      }
    },

    grantMatchedEmailRecipient: async ({
      documentId,
      requesterId,
      targetUserId,
      email,
      role,
      now
    }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      if (doc.ownerId && targetUserId === doc.ownerId) return { status: 'skipped-self' }
      if (
        upsertGrantInternal({ targetUserId, role, grantedBy: requesterId, now }).status !== 'ok'
      ) {
        return { status: 'cap-reached' }
      }
      for (const e of emailInvites.values()) {
        if (e.email === email && isOpenPending(e, now, false)) e.revokedAt = now
      }
      return {
        status: 'granted',
        doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug }
      }
    },

    createPendingEmailInvite: async ({ documentId, requesterId, email, role, note, now }) => {
      const gate = requireManager(documentId, requesterId, now)
      if (gate) return gate
      const existing = [...emailInvites.values()].find(
        (e) => e.email === email && isOpenPending(e, now, false)
      )
      if (existing && existing.expiresAt > now) {
        return { status: 'already-pending', inviteId: existing.id, role: existing.role }
      }
      if (existing) existing.revokedAt = now
      const openCount = [...emailInvites.values()].filter((e) => isOpenPending(e, now)).length
      if (openCount >= MAX_PENDING_EMAIL_INVITES) return { status: 'cap-reached' }

      const created: InMemoryEmailInvite = {
        id: randomUUID(),
        documentId: doc.documentId,
        email,
        role,
        invitedBy: requesterId,
        note,
        expiresAt: new Date(now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS),
        acceptedAt: null,
        acceptedByUserId: null,
        revokedAt: null,
        createdAt: now
      }
      emailInvites.set(created.id, created)
      return {
        status: 'invited',
        inviteId: created.id,
        role: created.role,
        doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug }
      }
    },

    findPendingEmailInviteForManager: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: true }, (invite) => ({
        status: 'ok' as const,
        invite: { id: invite.id, email: invite.email }
      })),

    extendPendingEmailInvite: async (args) => {
      extendCalls.push({
        documentId: args.documentId,
        inviteId: args.inviteId,
        requesterId: args.requesterId
      })
      return withPendingInvite({ ...args, requireUnexpired: true }, (invite) => {
        invite.expiresAt = new Date(args.now.getTime() + EMAIL_INVITE_TTL_DAYS * DAY_MS)
        return {
          status: 'ok' as const,
          doc: { documentId: doc.documentId, title: doc.title, slug: doc.slug },
          invite: {
            id: invite.id,
            email: invite.email,
            role: invite.role,
            expiresAt: invite.expiresAt,
            note: invite.note
          },
          extendedAt: args.now
        }
      })
    },

    updateEmailInviteRole: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: true }, (invite) => {
        invite.role = args.role
        return {
          status: 'ok' as const,
          data: {
            id: invite.id,
            email: invite.email,
            role: invite.role,
            expiresAt: invite.expiresAt.toISOString()
          }
        }
      }),

    revokeEmailInvite: async (args) =>
      withPendingInvite({ ...args, requireUnexpired: false }, (invite) => {
        invite.revokedAt = args.now
        return { status: 'ok' as const, data: { revoked: true as const } }
      })
  }

  const directory: SharingDirectoryPort = {
    getProfiles: async (ids) => {
      requestedProfileBatches.push([...ids])
      const build =
        options.profileBuilder ??
        ((id: string): ProfileLite => ({
          id,
          avatar_url: null,
          avatar_updated_at: null,
          full_name: `User ${id.slice(0, 4)}`,
          display_name: `u_${id.slice(0, 4)}`
        }))
      return ids.map(build)
    },
    getWorkspaceMembers: async () => {
      if (options.membersError) throw options.membersError
      return options.workspaceMembers ?? []
    },
    getUserEmails: async (ids) =>
      new Map(ids.map((id) => [id, options.emailForUserId ? options.emailForUserId(id) : null])),
    lookupUsersByEmail: async (emails) => {
      const out = new Map<string, MatchedEmailUser>()
      for (const email of emails) {
        const hit = matchedMap.get(email.toLowerCase())
        if (hit) out.set(email.toLowerCase(), hit)
      }
      return out
    },
    getSuppressedEmails: async (emails, matchedUsers) => {
      await options.onCheckSuppressed?.(emails, matchedUsers)
      const out = new Set<string>()
      for (const email of emails) {
        const lower = email.toLowerCase()
        const matched = matchedUsers.get(lower) ?? matchedMap.get(lower)
        if (suppressedSet.has(lower) && !matched?.emailReenabledAt) out.add(lower)
      }
      return out
    },
    validateEmails: async (emails) => {
      await options.onValidateEmails?.(emails)
      return new Map(emails.map((email) => [email, !invalidSet.has(email.toLowerCase())]))
    },
    enqueueInviteEmail: async (request, jobId) => {
      if (options.failEnqueueEmailFor?.(request)) throw new Error('redis queue unavailable')
      queuedEmails.push({ request, jobId })
    }
  }

  const rateLimitUsage = new Map<string, number>()
  const consumeRateLimit: ConsumeInviteRateLimit = async (
    bucket: InviteRateLimitBucket,
    key: string,
    points = 1
  ) => {
    const mapKey = `${bucket}:${key}`
    const used = rateLimitUsage.get(mapKey) ?? 0
    if (used + points > INVITE_RATE_LIMIT_SPECS[bucket].points) {
      return { kind: 'limited', retryAfter: 60 }
    }
    rateLimitUsage.set(mapKey, used + points)
    return { kind: 'allowed' }
  }

  return {
    store,
    directory,
    consumeRateLimit,
    doc,
    grants,
    links,
    emailInvites,
    events,
    publishedEvents,
    forgottenSlugs,
    stampedLeft,
    requestedProfileBatches,
    revokedLinkRoles,
    queuedEmails,
    mirrorUpserts,
    revokeCalls,
    extendCalls,
    setPurged: (next: boolean) => {
      purged = next
    }
  }
}
