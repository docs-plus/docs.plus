import { randomUUID } from 'node:crypto'

import type { DocumentAccessEvent } from '../../../../lib/accessRealtime'
import {
  activeGrantRole,
  type AgentAccessPolicy,
  type AllowedEffectiveRole,
  type DocumentRole,
  evaluateOwnershipTransferAction,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  isDocumentOwner,
  isInviteLinkRoleAboveFloor,
  isOpenDocument,
  MAX_DOCUMENT_GRANTS,
  resolveDocumentAccess,
  resolveGeneralAccess,
  resolvePreservedGrantExpiry,
  toTransferMutationFailure
} from '../../../../lib/documentAccess'
import { AppError } from '../../../../lib/errors'
import type { ProfileLite } from '../../../../lib/profiles'
import { normalizeSlug } from '../../../../lib/slug'
import type {
  AccessRequestEmailRequest,
  AccessRequestOutcomeEmailRequest,
  DocumentInviteEmailRequest,
  EmailJobData,
  OwnershipTransferEmailRequest,
  OwnershipTransferStatusEmailRequest
} from '../../../../types/email.types'
import {
  type AccessRequestRole,
  type ActiveInviteLinkRecord,
  type DocumentChatBanRow,
  type DocumentEditorRow,
  type InsertSharingNotification,
  INVITE_LINK_DEFAULT_EXPIRY_DAYS,
  type InviteLinkExpiryDays,
  type InviteLinkRole,
  type ManagerGateError,
  type MatchedEmailUser,
  type OwnerGateError,
  type WorkspaceMemberVisitRow
} from '../../types'

export const DAY_MS = 86_400_000
export const mirrorUnavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

export interface InMemoryDocument {
  documentId: string
  slug: string
  title: string | null
  ownerId: string | null
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  disableViewerExport: boolean
  allowVisitorCopy: boolean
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

export interface InMemoryAccessRequest {
  id: string
  documentId: string
  requesterUserId: string
  requestedRole: AccessRequestRole
  message: string | null
  status: 'pending' | 'approved' | 'declined'
  resolvedBy: string | null
  resolvedAt: Date | null
  cooldownUntil: Date | null
  createdAt: Date
}

export interface InMemoryOwnershipTransfer {
  id: string
  documentId: string
  fromOwnerId: string
  toUserId: string | null
  toEmail: string
  expiresAt: Date
  acceptedAt: Date | null
  declinedAt: Date | null
  cancelledAt: Date | null
  createdAt: Date
}

export interface InMemorySharingPortsOptions {
  documentId: string
  slug?: string
  aliases?: string[]
  title?: string | null
  ownerId?: string | null
  generalAccess?: GeneralAccess
  agentAccessPolicy?: AgentAccessPolicy
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
  chatBans?: DocumentChatBanRow[]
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
  accessRequests?: InMemoryAccessRequest[]
  transfers?: InMemoryOwnershipTransfer[]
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

export function createInMemorySharingState(options: InMemorySharingPortsOptions) {
  const initialNow = (options.now ?? (() => new Date('2026-12-07T12:00:00.000Z')))()
  const generalAccess = options.generalAccess ?? 'edit'

  const doc: InMemoryDocument = {
    documentId: options.documentId,
    slug: options.slug ?? 'team-spec',
    title: options.title === undefined ? 'Team Spec' : options.title,
    ownerId: options.ownerId === undefined ? null : options.ownerId,
    generalAccess,
    agentAccessPolicy: options.agentAccessPolicy ?? 'owner_only',
    disableViewerExport: options.disableViewerExport ?? false,
    allowVisitorCopy: options.allowVisitorCopy ?? true,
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
  const chatBans = new Map<string, DocumentChatBanRow>(
    (options.chatBans ?? []).map((b) => [b.userId, { ...b }])
  )
  const accessRequests = new Map<string, InMemoryAccessRequest>(
    (options.accessRequests ?? []).map((r) => [r.id, { ...r }])
  )
  const transfers = new Map<string, InMemoryOwnershipTransfer>(
    (options.transfers ?? []).map((t) => [t.id, { ...t }])
  )
  const slugAliases = new Set((options.aliases ?? []).map((a) => normalizeSlug(a)))
  const matchedMap = new Map((options.matchedUsers ?? []).map((u) => [u.email.toLowerCase(), u]))
  const suppressedSet = new Set((options.suppressedEmails ?? []).map((e) => e.toLowerCase()))
  const invalidSet = new Set((options.invalidEmails ?? []).map((e) => e.toLowerCase()))

  const events: string[] = []
  const publishedEvents: DocumentAccessEvent[] = []
  const forgottenSlugs: string[] = []
  const stampedLeft: Array<{ userIds?: readonly string[]; keepUserIds?: readonly string[] }> = []
  const requestedProfileBatches: string[][] = []
  const revokedLinkRoles: InviteLinkRole[][] = []
  const queuedJobs: Array<{ data: EmailJobData; jobId?: string }> = []
  const queuedByType = {
    'document-invite': [] as Array<{ request: DocumentInviteEmailRequest; jobId?: string }>,
    'access-request': [] as Array<{ request: AccessRequestEmailRequest; jobId?: string }>,
    'access-request-outcome': [] as Array<{
      request: AccessRequestOutcomeEmailRequest
      jobId?: string
    }>,
    'ownership-transfer': [] as Array<{ request: OwnershipTransferEmailRequest; jobId?: string }>,
    'ownership-transfer-status': [] as Array<{
      request: OwnershipTransferStatusEmailRequest
      jobId?: string
    }>
  }
  const notifications: Array<Parameters<InsertSharingNotification>[0]> = []
  const mirrorUpserts: Array<{
    documentId: string
    userId: string
    role: DocumentRole
    expiresAt?: Date | null
  }> = []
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
      { now }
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
    expiresAt?: Date | null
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

    const nextExpiresAt = resolvePreservedGrantExpiry(existing, args.expiresAt, args.now)

    events.push(`mirror:grant.upsert:${args.targetUserId}`)
    if (options.failMirrorUpsert) throw mirrorUnavailable()
    mirrorUpserts.push({
      documentId: doc.documentId,
      userId: args.targetUserId,
      role: args.role,
      expiresAt: nextExpiresAt
    })

    events.push(`store:grant.upsert:${args.targetUserId}`)
    const saved: InMemoryGrant = {
      documentId: doc.documentId,
      userId: args.targetUserId,
      role: args.role,
      grantedBy: args.grantedBy,
      inviteLinkId: args.inviteLinkId ?? existing?.inviteLinkId ?? null,
      emailInviteId: args.emailInviteId ?? existing?.emailInviteId ?? null,
      revokedAt: null,
      expiresAt: nextExpiresAt,
      createdAt: existing?.createdAt ?? args.now,
      updatedAt: args.now
    }
    grants.set(args.targetUserId, saved)

    const nextRes = resolveDocumentAccess(
      doc,
      { userId: args.targetUserId },
      { role: saved.role, revokedAt: null, expiresAt: saved.expiresAt },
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

  const findActiveTransfer = (now: Date): InMemoryOwnershipTransfer | null =>
    [...transfers.values()].find(
      (t) =>
        t.documentId === doc.documentId &&
        t.acceptedAt === null &&
        t.declinedAt === null &&
        t.cancelledAt === null &&
        t.expiresAt.getTime() > now.getTime()
    ) ?? null

  const acceptTransferInternal = (args: {
    transferId: string
    callerId: string
    callerEmail?: string | null
    now: Date
  }) => {
    const transfer = transfers.get(args.transferId) ?? null
    const verdict = evaluateOwnershipTransferAction({
      transfer,
      documentId: doc.documentId,
      doc,
      docPurged: purged,
      callerId: args.callerId,
      callerEmail: args.callerEmail,
      mode: 'accept',
      now: args.now
    })
    if (!verdict.ok) return toTransferMutationFailure(verdict.reason)
    const validTransfer = verdict.transfer

    events.push(`mirror:grant.upsert:${validTransfer.fromOwnerId}`)
    if (options.failMirrorUpsert) throw mirrorUnavailable()
    events.push(`mirror:doc:transfer:${args.callerId}`)
    if (options.failMirrorWrite) throw mirrorUnavailable()
    events.push(`mirror:grant.delete:${args.callerId}`)
    if (options.failMirrorDelete) throw mirrorUnavailable()

    const previousOwnerId = validTransfer.fromOwnerId
    doc.ownerId = args.callerId
    grants.delete(args.callerId)
    grants.set(previousOwnerId, {
      documentId: doc.documentId,
      userId: previousOwnerId,
      role: 'full',
      grantedBy: args.callerId,
      inviteLinkId: null,
      emailInviteId: null,
      revokedAt: null,
      expiresAt: null,
      createdAt: args.now,
      updatedAt: args.now
    })
    validTransfer.acceptedAt = args.now
    events.push('ws:ownership-transferred')
    publishedEvents.push({
      documentId: doc.documentId,
      action: 'ownership-transferred',
      ownerId: args.callerId,
      userIds: [previousOwnerId, args.callerId],
      timestamp: args.now.toISOString()
    })
    return {
      status: 'ok' as const,
      data: {
        transferId: validTransfer.id,
        documentId: doc.documentId,
        slug: doc.slug,
        title: doc.title,
        fromOwnerId: previousOwnerId,
        newOwnerId: args.callerId
      }
    }
  }

  const declineTransferInternal = (args: {
    transferId: string
    callerId: string
    callerEmail?: string | null
    now: Date
  }) => {
    const transfer = transfers.get(args.transferId) ?? null
    const verdict = evaluateOwnershipTransferAction({
      transfer,
      documentId: doc.documentId,
      doc,
      docPurged: purged,
      callerId: args.callerId,
      callerEmail: args.callerEmail,
      mode: 'decline',
      now: args.now
    })
    if (!verdict.ok) return toTransferMutationFailure(verdict.reason)
    const validTransfer = verdict.transfer
    validTransfer.declinedAt = args.now
    return {
      status: 'ok' as const,
      transferId: validTransfer.id,
      documentId: doc.documentId,
      slug: doc.slug,
      title: doc.title,
      fromOwnerId: validTransfer.fromOwnerId
    }
  }

  return {
    options,
    initialNow,
    doc,
    getPurged: () => purged,
    setPurged: (next: boolean) => {
      purged = next
    },
    grants,
    links,
    emailInvites,
    chatBans,
    accessRequests,
    transfers,
    slugAliases,
    matchedMap,
    suppressedSet,
    invalidSet,
    events,
    publishedEvents,
    forgottenSlugs,
    stampedLeft,
    requestedProfileBatches,
    revokedLinkRoles,
    queuedJobs,
    queuedByType,
    notifications,
    mirrorUpserts,
    revokeCalls,
    extendCalls,
    activeGrants,
    isOpenPending,
    requireOwned,
    requireManager,
    requireLinkGate,
    mintLink,
    withPendingInvite,
    upsertGrantInternal,
    findActiveTransfer,
    acceptTransferInternal,
    declineTransferInternal
  }
}

export type InMemorySharingState = ReturnType<typeof createInMemorySharingState>
