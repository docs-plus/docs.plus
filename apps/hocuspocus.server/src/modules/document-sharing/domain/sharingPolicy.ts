import {
  activeGrantRole,
  type AllowedEffectiveRole,
  type DocumentGrantRecord,
  type DocumentRole,
  type EffectiveRole,
  type GeneralAccess,
  hasRoleAtLeast,
  isInviteLinkRoleAboveFloor,
  type ManagedDocumentMeta,
  resolveDocumentAccess,
  resolveGeneralAccess,
  ROLE_RANK
} from '../../../lib/documentAccess'
import { isHouseEmailFormat } from '../../../lib/email/validateEmail'
import type { ProfileLite } from '../../../lib/profiles'
import {
  type AccessRequestRole,
  type ActiveDocumentGrantRow,
  type ActiveInviteLinkRecord,
  type DocumentAccessRequestRow,
  type DocumentAccessRequestView,
  type DocumentChatBanRow,
  type DocumentChatBanView,
  type DocumentEditorPerson,
  type DocumentEditorRow,
  type DocumentGrantPerson,
  type DocumentInviteLinkView,
  type DocumentLastEdit,
  type DocumentOwnershipTransferRow,
  type DocumentOwnershipTransferView,
  type DocumentSharingPeopleResult,
  type EmailInviteItemResult,
  type EmailRedeemCandidate,
  type EmailRedeemDecision,
  type InviteLinkRecord,
  type InviteLinkRole,
  type InviteRateLimitBucket,
  type InviteRateLimitOutcome,
  type InviteRateLimitSpec,
  type LinkRedeemCandidate,
  type LinkRedeemDecision,
  MAX_EMAIL_INVITES_PER_HOUR,
  MAX_GRANT_EXPIRY_DAYS,
  type PendingEmailInviteRecord,
  type PendingEmailInviteView,
  type PeopleSnapshotDocument,
  type PreparedPeopleRoster,
  type RateLimitFailureOutcome,
  type WorkspaceMemberVisitRow
} from '../types'
import { buildInviteUrl, isUsableInviteSecret, signInviteLinkToken } from './inviteTokens'

/** ADR-0005 fail-closed rate limit specifications for invite, request, and transfer endpoints. */
export const INVITE_RATE_LIMIT_SPECS: Readonly<Record<InviteRateLimitBucket, InviteRateLimitSpec>> =
  {
    linkReset: { points: 10, duration: 3600, keyPrefix: 'rl-invite-link-reset' },
    preview: { points: 30, duration: 60, keyPrefix: 'rl-invite-preview' },
    redeem: { points: 10, duration: 60, keyPrefix: 'rl-invite-redeem' },
    emailInvite: {
      points: MAX_EMAIL_INVITES_PER_HOUR,
      duration: 3600,
      keyPrefix: 'rl-invite-email-recipients'
    },
    emailResend: { points: 1, duration: 300, keyPrefix: 'rl-invite-email-resend' },
    accessRequest: { points: 10, duration: 3600, keyPrefix: 'rl-doc-access-request' },
    ownershipTransfer: { points: 5, duration: 3600, keyPrefix: 'rl-doc-owner-transfer' }
  }

const GRANT_EXPIRY_MAX_MS = (MAX_GRANT_EXPIRY_DAYS + 1) * 86_400_000

/**
 * Validates optional grant expiration:
 * - `undefined` => preserve existing expiry
 * - `null` => clear expiry
 * - ISO string => strictly in the future and at most 365 days (+1d tz slack for local 23:59) ahead
 */
export const parseGrantExpiresAt = (
  raw: string | null | undefined,
  now: Date
): { ok: true; value: Date | null | undefined } | { ok: false } => {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null) return { ok: true, value: null }
  const parsedMs = Date.parse(raw)
  if (Number.isNaN(parsedMs)) return { ok: false }
  const delta = parsedMs - now.getTime()
  if (delta <= 0 || delta > GRANT_EXPIRY_MAX_MS) return { ok: false }
  return { ok: true, value: new Date(parsedMs) }
}

/** Clamps any `full` document role down to `edit` for access-request presentation. */
export const toAccessRequestRole = (role: DocumentRole): AccessRequestRole =>
  role === 'full' ? 'edit' : role

/** True when `caller` is either the transfer sender or the named transfer recipient. */
export const isOwnershipTransferParty = (
  transfer: Pick<DocumentOwnershipTransferRow, 'fromOwnerId' | 'toUserId' | 'toEmail'>,
  callerId: string,
  callerEmail?: string | null
): { visible: boolean; isRecipient: boolean } => {
  const isOwner = transfer.fromOwnerId === callerId
  const normalizedEmail = callerEmail?.trim().toLowerCase() ?? ''
  const isRecipient =
    (transfer.toUserId !== null && transfer.toUserId === callerId) ||
    (normalizedEmail.length > 0 && normalizedEmail === transfer.toEmail.trim().toLowerCase())
  return { visible: isOwner || isRecipient, isRecipient }
}

export const toRateLimitFailure = (
  outcome: InviteRateLimitOutcome
): RateLimitFailureOutcome | null => {
  if (outcome.kind === 'unavailable') return { status: 'rate-limit-unavailable' }
  if (outcome.kind === 'limited') {
    return { status: 'rate-limited', retryAfter: outcome.retryAfter }
  }
  return null
}

/** Emails appear only to Owner and Full access callers. */
export const canSeeGrantEmails = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Visitors remain strictly Owner-only so non-owners never enumerate passive readers. */
export const canSeeVisitors = (role: EffectiveRole): boolean => role === 'owner'

/** Owner and Full access can add, change, or remove collaborator grants. */
export const canManageGrants = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Older invite links cannot re-admit a collaborator removed after the link was minted. */
export const isInviteLinkUsableAfterRevoke = (
  linkCreatedAt: Date,
  grantRevokedAt: Date | null | undefined
): boolean => grantRevokedAt == null || linkCreatedAt.getTime() > grantRevokedAt.getTime()

/** Full access invitations strictly require an exact verified email match; `confirmMismatch` is forbidden. */
const canClaimWithEmailMismatch = (role: DocumentRole): boolean => role !== 'full'

export const toInviteLinkView = (
  row: ActiveInviteLinkRecord,
  appUrl: string,
  secret: string
): DocumentInviteLinkView => ({
  id: row.id,
  role: row.role,
  expiresAt: row.expiresAt.toISOString(),
  url: buildInviteUrl(appUrl, signInviteLinkToken(row.id, secret)),
  useCount: row.useCount
})

const parseTimestampMs = (iso: string): number => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Pure roster preparation for `GET /:documentId/people`.
 * Sorts editors owner-first, deduplicates non-editor visitors, and collects the minimal profile batch.
 */
export const preparePeopleRoster = (args: {
  ownerId: string | null
  effectiveRole: AllowedEffectiveRole
  editors: readonly DocumentEditorRow[]
  grants: readonly ActiveDocumentGrantRow[]
  members: readonly WorkspaceMemberVisitRow[]
  chatBans?: readonly DocumentChatBanRow[]
  accessRequests?: readonly DocumentAccessRequestRow[]
  pendingTransfer?: DocumentOwnershipTransferRow | null
}): PreparedPeopleRoster => {
  const includeVisitors = canSeeVisitors(args.effectiveRole)
  const includeEmails = canSeeGrantEmails(args.effectiveRole)
  const includeManagerInvites = canManageGrants(args.effectiveRole)

  // Re-sort defensively in case a caller or store returns rows unsorted.
  const sortedEditors = [...args.editors].sort(
    (a, b) => b.lastEditAt.getTime() - a.lastEditAt.getTime() || a.userId.localeCompare(b.userId)
  )

  const editorIdSet = new Set<string>()
  const editorEntries: Array<{ userId: string; lastEditAt: Date | null; isOwner: boolean }> = []
  if (args.ownerId) {
    editorIdSet.add(args.ownerId)
    editorEntries.push({
      userId: args.ownerId,
      lastEditAt: sortedEditors.find((row) => row.userId === args.ownerId)?.lastEditAt ?? null,
      isOwner: true
    })
  }
  for (const row of sortedEditors) {
    if (editorIdSet.has(row.userId)) continue
    editorIdSet.add(row.userId)
    editorEntries.push({ userId: row.userId, lastEditAt: row.lastEditAt, isOwner: false })
  }

  const visitorSeenById = new Map<string, string>()
  for (const member of args.members) {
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

  const grantUserIds = args.grants.map((row) => row.userId)
  const transferProfileIds = args.pendingTransfer
    ? [
        args.pendingTransfer.fromOwnerId,
        ...(args.pendingTransfer.toUserId ? [args.pendingTransfer.toUserId] : [])
      ]
    : []
  const profileIds = [
    ...editorEntries.map((entry) => entry.userId),
    ...(includeVisitors ? visitorEntries.map((visitor) => visitor.userId) : []),
    ...grantUserIds,
    ...(includeManagerInvites ? (args.chatBans ?? []).map((ban) => ban.userId) : []),
    ...(includeManagerInvites ? (args.accessRequests ?? []).map((req) => req.requesterUserId) : []),
    ...transferProfileIds
  ]

  return {
    newestEdit: sortedEditors[0] ?? null,
    editorEntries,
    visitorEntries,
    includeVisitors,
    includeEmails,
    includeManagerInvites,
    grantUserIds,
    profileIds
  }
}

export const projectDocumentPeople = (args: {
  doc: PeopleSnapshotDocument
  requesterId?: string
  callerEmail?: string | null
  generalAccess: GeneralAccess
  effectiveRole: AllowedEffectiveRole
  grants: readonly ActiveDocumentGrantRow[]
  inviteLinks?: readonly InviteLinkRecord[]
  pendingEmailInvites?: readonly PendingEmailInviteRecord[]
  chatBans?: readonly DocumentChatBanRow[]
  accessRequests?: readonly DocumentAccessRequestRow[]
  pendingTransfer?: DocumentOwnershipTransferRow | null
  roster: PreparedPeopleRoster
  profileById: ReadonlyMap<string, ProfileLite>
  emailById: ReadonlyMap<string, string | null>
  inviteSecret?: string
  appUrl: string
  now: Date
}): DocumentSharingPeopleResult => {
  const { roster, profileById, emailById } = args

  const lastEdit: DocumentLastEdit | null = roster.newestEdit
    ? {
        userId: roster.newestEdit.userId,
        profile: profileById.get(roster.newestEdit.userId) ?? null,
        lastEditAt: roster.newestEdit.lastEditAt.toISOString()
      }
    : null

  const editors: DocumentEditorPerson[] = roster.editorEntries.map((entry) => ({
    userId: entry.userId,
    profile: profileById.get(entry.userId) ?? null,
    lastEditAt: entry.lastEditAt ? entry.lastEditAt.toISOString() : null,
    isOwner: entry.isOwner
  }))

  const grants: DocumentGrantPerson[] = args.grants.map((row) => {
    const resolved = resolveDocumentAccess(
      args.doc,
      { userId: row.userId },
      { role: row.role, revokedAt: null, expiresAt: row.expiresAt },
      { now: args.now }
    )
    const effectiveRole: AllowedEffectiveRole =
      resolved.status === 'allow' ? resolved.effectiveRole : row.role
    const canSeeExpiry =
      roster.includeManagerInvites ||
      (args.requesterId !== undefined && row.userId === args.requesterId)
    return {
      userId: row.userId,
      role: row.role,
      ...(roster.includeEmails ? { email: emailById.get(row.userId) ?? null } : {}),
      profile: profileById.get(row.userId) ?? null,
      grantedBy: row.grantedBy,
      createdAt: row.createdAt.toISOString(),
      expiresAt: canSeeExpiry && row.expiresAt ? row.expiresAt.toISOString() : null,
      effectiveRole
    }
  })

  const inviteLinks: DocumentInviteLinkView[] | undefined = roster.includeManagerInvites
    ? (args.inviteLinks ?? []).flatMap((row) => {
        if (row.role === 'full' || !isUsableInviteSecret(args.inviteSecret)) return []
        const role: InviteLinkRole = row.role
        if (!isInviteLinkRoleAboveFloor(role, args.generalAccess)) return []
        return [toInviteLinkView({ ...row, role }, args.appUrl, args.inviteSecret)]
      })
    : undefined

  const pendingEmailInvites: PendingEmailInviteView[] | undefined = roster.includeManagerInvites
    ? (args.pendingEmailInvites ?? []).map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role,
        note: row.note,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString()
      }))
    : undefined

  const chatBans: DocumentChatBanView[] | undefined = roster.includeManagerInvites
    ? (args.chatBans ?? []).map((row) => ({
        userId: row.userId,
        bannedBy: row.bannedBy,
        createdAt: row.createdAt,
        profile: profileById.get(row.userId) ?? null
      }))
    : undefined

  const accessRequests: DocumentAccessRequestView[] | undefined = roster.includeManagerInvites
    ? (args.accessRequests ?? []).map((row) => ({
        id: row.id,
        requesterUserId: row.requesterUserId,
        requestedRole: row.requestedRole,
        message: row.message,
        createdAt: row.createdAt.toISOString(),
        profile: profileById.get(row.requesterUserId) ?? null,
        ...(roster.includeEmails ? { email: emailById.get(row.requesterUserId) ?? null } : {})
      }))
    : undefined

  let pendingTransfer: DocumentOwnershipTransferView | null | undefined
  if (args.pendingTransfer && args.requesterId) {
    const party = isOwnershipTransferParty(args.pendingTransfer, args.requesterId, args.callerEmail)
    if (party.visible) {
      pendingTransfer = {
        id: args.pendingTransfer.id,
        fromOwnerId: args.pendingTransfer.fromOwnerId,
        toUserId: args.pendingTransfer.toUserId,
        toEmail: args.pendingTransfer.toEmail,
        expiresAt: args.pendingTransfer.expiresAt.toISOString(),
        createdAt: args.pendingTransfer.createdAt.toISOString(),
        fromOwnerProfile: profileById.get(args.pendingTransfer.fromOwnerId) ?? null,
        toProfile: args.pendingTransfer.toUserId
          ? (profileById.get(args.pendingTransfer.toUserId) ?? null)
          : null,
        isRecipient: party.isRecipient
      }
    }
  }

  return {
    lastEdit,
    editors,
    visitorCount: roster.visitorEntries.length,
    ...(roster.includeVisitors
      ? {
          visitors: roster.visitorEntries.map((visitor) => ({
            userId: visitor.userId,
            profile: profileById.get(visitor.userId) ?? null,
            lastSeenAt: visitor.lastSeenAt
          }))
        }
      : {}),
    generalAccess: args.generalAccess,
    agentAccessPolicy: args.doc.agentAccessPolicy ?? 'owner_only',
    disableViewerExport: args.doc.disableViewerExport ?? false,
    allowVisitorCopy: args.doc.allowVisitorCopy ?? true,
    effectiveRole: args.effectiveRole,
    grants,
    ...(roster.includeManagerInvites
      ? { inviteLinks, pendingEmailInvites, chatBans, accessRequests }
      : {}),
    ...(pendingTransfer !== undefined ? { pendingTransfer } : {})
  }
}

/**
 * Unified validity policy for `dpi_` invite links across preview and redeem.
 * Preview collapses both failure arms into uniform 404 (`invalid`); redeem distinguishes `410`.
 */
export const evaluateLinkInviteValidity = <
  TLink extends { role: DocumentRole; expiresAt: Date; revokedAt: Date | null }
>(args: {
  link: TLink | null
  metadata: ManagedDocumentMeta | null
  purged: boolean
  now: Date
}):
  | { status: 'ok'; link: TLink; role: InviteLinkRole; doc: ManagedDocumentMeta }
  | { status: 'invalid' }
  | { status: 'document-unavailable' } => {
  if (!args.link) return { status: 'invalid' }
  if (!args.metadata || args.metadata.deletedAt != null || args.purged) {
    return { status: 'document-unavailable' }
  }
  if (
    args.link.revokedAt != null ||
    args.link.expiresAt.getTime() <= args.now.getTime() ||
    args.link.role === 'full' ||
    !isInviteLinkRoleAboveFloor(args.link.role, resolveGeneralAccess(args.metadata))
  ) {
    return { status: 'invalid' }
  }
  return { status: 'ok', link: args.link, role: args.link.role, doc: args.metadata }
}

/**
 * Unified validity policy for `dpe_` email invites across preview and redeem.
 * Preview collapses both failure arms into uniform 404 (`invalid`); redeem distinguishes `410`.
 */
export const evaluateEmailInviteValidity = <
  TInvite extends { expiresAt: Date; acceptedAt: Date | null; revokedAt: Date | null }
>(args: {
  invite: TInvite | null
  metadata: ManagedDocumentMeta | null
  purged: boolean
  now: Date
}):
  | { status: 'ok'; invite: TInvite; doc: ManagedDocumentMeta }
  | { status: 'invalid' }
  | { status: 'document-unavailable' } => {
  if (!args.invite) return { status: 'invalid' }
  if (!args.metadata || args.metadata.deletedAt != null || args.purged) {
    return { status: 'document-unavailable' }
  }
  if (
    args.invite.revokedAt != null ||
    args.invite.acceptedAt != null ||
    args.invite.expiresAt.getTime() <= args.now.getTime()
  ) {
    return { status: 'invalid' }
  }
  return { status: 'ok', invite: args.invite, doc: args.metadata }
}

export const decideLinkRedeem = (args: {
  link: LinkRedeemCandidate | null
  metadata: ManagedDocumentMeta | null
  purged: boolean
  callerId: string
  existingGrant: DocumentGrantRecord | null
  now: Date
}): LinkRedeemDecision => {
  const validity = evaluateLinkInviteValidity({
    link: args.link,
    metadata: args.metadata,
    purged: args.purged,
    now: args.now
  })
  if (validity.status !== 'ok') return { action: 'abort', outcome: validity }

  const { link, doc, role } = validity
  if (
    doc.ownerId !== args.callerId &&
    !isInviteLinkUsableAfterRevoke(link.createdAt, args.existingGrant?.revokedAt)
  ) {
    return { action: 'abort', outcome: { status: 'invalid' } }
  }

  const prior = checkAlreadyGranted({
    ownerId: doc.ownerId,
    callerId: args.callerId,
    targetRole: role,
    existingGrant: args.existingGrant,
    now: args.now
  })
  if (prior.alreadyGranted) {
    return {
      action: 'abort',
      outcome: {
        status: 'ok',
        data: {
          status: 'already-granted',
          documentId: doc.documentId,
          slug: doc.slug,
          role: prior.role
        }
      }
    }
  }

  return {
    action: 'grant',
    doc,
    role,
    grantedBy: link.createdBy,
    inviteLinkId: link.id
  }
}

export const decideEmailRedeem = (args: {
  invite: EmailRedeemCandidate | null
  metadata: ManagedDocumentMeta | null
  purged: boolean
  callerId: string
  callerEmail?: string | null
  confirmMismatch?: boolean
  existingGrant: DocumentGrantRecord | null
  now: Date
}): EmailRedeemDecision => {
  const validity = evaluateEmailInviteValidity({
    invite: args.invite,
    metadata: args.metadata,
    purged: args.purged,
    now: args.now
  })
  if (validity.status !== 'ok') return { action: 'abort', outcome: validity }

  const { invite, doc } = validity
  const match = evaluateRedeemEmailMismatch({
    invitedEmail: invite.email,
    callerEmail: args.callerEmail,
    role: invite.role,
    confirmMismatch: args.confirmMismatch
  })
  if (match === 'forbidden') {
    return { action: 'abort', outcome: { status: 'email-mismatch-forbidden' } }
  }
  if (match === 'confirm-required') {
    return {
      action: 'abort',
      outcome: {
        status: 'ok',
        data: {
          status: 'email-mismatch',
          documentId: doc.documentId,
          slug: doc.slug,
          role: invite.role,
          invitedEmail: invite.email,
          currentEmail: args.callerEmail ?? '',
          allowMismatchClaim: true
        }
      }
    }
  }

  const prior = checkAlreadyGranted({
    ownerId: doc.ownerId,
    callerId: args.callerId,
    targetRole: invite.role,
    existingGrant: args.existingGrant,
    now: args.now
  })
  if (prior.alreadyGranted) {
    return {
      action: 'accept-already-granted',
      inviteId: invite.id,
      outcome: {
        status: 'ok',
        data: {
          status: 'already-granted',
          documentId: doc.documentId,
          slug: doc.slug,
          role: prior.role
        }
      }
    }
  }

  return {
    action: 'grant',
    doc,
    role: invite.role,
    grantedBy: invite.invitedBy,
    emailInviteId: invite.id
  }
}

/** Computes mismatch flags for `/invites/preview` (unauthenticated/anonymous callers never show mismatch). */
export const evaluatePreviewEmailMismatch = (args: {
  invitedEmail: string
  callerEmail?: string | null
  role: DocumentRole
  isAnonymous?: boolean
}): { emailMismatch: boolean; allowMismatchClaim: boolean } => {
  const callerEmail =
    !args.isAnonymous && args.callerEmail ? args.callerEmail.trim().toLowerCase() : null
  const emailMismatch =
    callerEmail !== null ? callerEmail !== args.invitedEmail.trim().toLowerCase() : false
  return { emailMismatch, allowMismatchClaim: canClaimWithEmailMismatch(args.role) }
}

/** Enforces email-match rules for `/invites/redeem` (`full` forbids `confirmMismatch`). */
const evaluateRedeemEmailMismatch = (args: {
  invitedEmail: string
  callerEmail?: string | null
  role: DocumentRole
  confirmMismatch?: boolean
}): 'match' | 'forbidden' | 'confirm-required' => {
  const invitedEmail = args.invitedEmail.trim().toLowerCase()
  const currentEmail = args.callerEmail?.trim().toLowerCase() ?? ''
  if (currentEmail && currentEmail === invitedEmail) return 'match'
  if (!canClaimWithEmailMismatch(args.role)) return 'forbidden'
  return args.confirmMismatch ? 'match' : 'confirm-required'
}

const checkAlreadyGranted = (args: {
  ownerId: string | null
  callerId: string
  targetRole: DocumentRole
  existingGrant: DocumentGrantRecord | null
  now: Date
}): { alreadyGranted: false } | { alreadyGranted: true; role: AllowedEffectiveRole } => {
  if (args.ownerId === args.callerId) {
    return { alreadyGranted: true, role: 'owner' }
  }
  const existingActiveRole = activeGrantRole(args.existingGrant, args.now)
  if (existingActiveRole !== null && ROLE_RANK[existingActiveRole] >= ROLE_RANK[args.targetRole]) {
    return { alreadyGranted: true, role: existingActiveRole }
  }
  return { alreadyGranted: false }
}

export const normalizeUniqueEmails = (emails: readonly string[]): string[] => {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of emails) {
    const normalized = raw.trim().toLowerCase()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    unique.push(normalized)
  }
  return unique
}

export const classifyEmailBatchPreMx = (
  uniqueEmails: readonly string[],
  requesterEmail?: string | null
): { decided: Map<string, EmailInviteItemResult>; syntaxCandidates: string[] } => {
  const callerEmail = requesterEmail?.trim().toLowerCase() ?? ''
  const decided = new Map<string, EmailInviteItemResult>()
  const syntaxCandidates: string[] = []

  for (const email of uniqueEmails) {
    if (callerEmail && email === callerEmail) {
      decided.set(email, { email, status: 'skipped-self' })
    } else if (!isHouseEmailFormat(email)) {
      decided.set(email, { email, status: 'invalid' })
    } else {
      syntaxCandidates.push(email)
    }
  }

  return { decided, syntaxCandidates }
}

export const partitionMxValidatedEmails = (
  syntaxCandidates: readonly string[],
  mxValidity: ReadonlyMap<string, boolean>,
  preDecided: ReadonlyMap<string, EmailInviteItemResult>
): { validEmails: string[]; decided: Map<string, EmailInviteItemResult> } => {
  const decided = new Map(preDecided)
  const validEmails: string[] = []

  for (const email of syntaxCandidates) {
    if (mxValidity.get(email) === true) validEmails.push(email)
    else decided.set(email, { email, status: 'invalid' })
  }

  return { validEmails, decided }
}
