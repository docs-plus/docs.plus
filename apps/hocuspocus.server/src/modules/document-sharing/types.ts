import type { Hono, MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { DocumentAccessEvent } from '../../lib/accessRealtime'
import {
  type AgentAccessPolicy,
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  type InviteLinkRole,
  type KeepGrantEntry,
  type ManagedDocumentMeta,
  MAX_DOCUMENT_GRANTS
} from '../../lib/documentAccess'
import type { AccessMirrorDeps, StampMembersLeft } from '../../lib/documentAccessMirror'
import type { GetOwnerProfiles, ProfileLite } from '../../lib/profiles'
import type { DocumentInviteEmailRequest } from '../../types/email.types'
import type { RedisClient } from '../../types/redis.types'

export {
  type AgentAccessPolicy,
  type InviteLinkRole,
  type KeepGrantEntry,
  MAX_DOCUMENT_GRANTS,
  type StampMembersLeft
}

export const MAX_EMAIL_INVITES_PER_REQUEST = 10
export const MAX_EMAIL_INVITES_PER_HOUR = 30
export const MAX_PENDING_EMAIL_INVITES = 50
export const EMAIL_INVITE_TTL_DAYS = 14
export const INVITE_LINK_DEFAULT_EXPIRY_DAYS = 7

export type InviteLinkExpiryDays = 1 | 7 | 30

export interface WorkspaceMemberVisitRow {
  member_id: string
  created_at: string
  updated_at: string | null
}

export interface DocumentLastEdit {
  userId: string
  profile: ProfileLite | null
  lastEditAt: string
}

export interface DocumentEditorPerson {
  userId: string
  profile: ProfileLite | null
  lastEditAt: string | null
  isOwner: boolean
}

export interface DocumentVisitorPerson {
  userId: string
  profile: ProfileLite | null
  lastSeenAt: string
}

export interface DocumentPeopleResult {
  lastEdit: DocumentLastEdit | null
  editors: DocumentEditorPerson[]
  visitorCount: number
  visitors?: DocumentVisitorPerson[]
}

export interface DocumentGrantPerson {
  userId: string
  role: DocumentRole
  email?: string | null
  profile: ProfileLite | null
  grantedBy: string
  createdAt: string
  expiresAt: string | null
  effectiveRole: AllowedEffectiveRole
}

export interface DocumentInviteLinkView {
  id: string
  role: InviteLinkRole
  expiresAt: string
  url: string
  useCount: number
}

export interface PendingEmailInviteView {
  id: string
  email: string
  role: DocumentRole
  note: string | null
  expiresAt: string
  createdAt: string
}

export interface DocumentSharingPeopleResult extends DocumentPeopleResult {
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  effectiveRole: AllowedEffectiveRole
  grants: DocumentGrantPerson[]
  inviteLinks?: DocumentInviteLinkView[]
  pendingEmailInvites?: PendingEmailInviteView[]
}

export interface InvitePreviewResult {
  kind: 'link' | 'email'
  documentId: string
  slug: string
  title: string
  role: DocumentRole
  inviterName: string
  expiresAt: string
  email?: string
  note?: string | null
  emailMismatch?: boolean
  allowMismatchClaim?: boolean
}

export interface InviteRedeemResult {
  status: 'granted' | 'already-granted' | 'email-mismatch'
  documentId: string
  slug: string
  role: AllowedEffectiveRole
  invitedEmail?: string
  currentEmail?: string
  allowMismatchClaim?: boolean
}

export type EmailInviteItemStatus =
  | 'granted'
  | 'invited'
  | 'skipped-self'
  | 'suppressed'
  | 'invalid'
  | 'already-pending'
  | 'cap-reached'

export interface EmailInviteItemResult {
  email: string
  status: EmailInviteItemStatus
  role?: DocumentRole
  inviteId?: string
}

export interface EmailInviteSummary {
  id: string
  email: string
  role: DocumentRole
  expiresAt: string
}

export type InviteRateLimitBucket =
  'linkReset' | 'preview' | 'redeem' | 'emailInvite' | 'emailResend'

export interface InviteRateLimitSpec {
  points: number
  duration: number
  keyPrefix: string
}

export type InviteRateLimitOutcome =
  { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }

export type RateLimitFailureOutcome =
  { status: 'rate-limited'; retryAfter: number } | { status: 'rate-limit-unavailable' }

export type ConsumeInviteRateLimit = (
  bucket: InviteRateLimitBucket,
  key: string,
  points?: number
) => Promise<InviteRateLimitOutcome>

export interface MatchedEmailUser {
  id: string
  email: string
  emailReenabledAt: string | null
}

export type GetWorkspaceMembers = (documentId: string) => Promise<WorkspaceMemberVisitRow[]>
export type GetUserEmails = (userIds: string[]) => Promise<Map<string, string | null>>
export type LookupUsersByEmail = (
  emails: readonly string[]
) => Promise<Map<string, MatchedEmailUser>>
export type GetSuppressedEmails = (
  emails: readonly string[],
  matchedUsers: ReadonlyMap<string, MatchedEmailUser>,
  now: Date
) => Promise<Set<string>>
export type ValidateEmailsFn = (emails: readonly string[]) => Promise<Map<string, boolean>>
export type EnqueueInviteEmail = (
  request: DocumentInviteEmailRequest,
  jobId?: string
) => Promise<unknown>

export interface SharingDirectoryPort {
  getProfiles: GetOwnerProfiles
  getWorkspaceMembers: GetWorkspaceMembers
  getUserEmails: GetUserEmails
  lookupUsersByEmail: LookupUsersByEmail
  getSuppressedEmails: GetSuppressedEmails
  validateEmails: ValidateEmailsFn
  enqueueInviteEmail: EnqueueInviteEmail
}

export type SharingMirrorDeps = AccessMirrorDeps
export type VerifiedInviteToken = { kind: 'link'; id: string } | { kind: 'email'; id: string }

export type OwnerGateError =
  { status: 'not-found' } | { status: 'open-document' } | { status: 'forbidden' }

export type ManagerGateError = OwnerGateError | { status: 'unavailable' }

export interface PeopleSnapshotDocument {
  documentId: string
  ownerId: string | null
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
}

export interface DocumentEditorRow {
  userId: string
  lastEditAt: Date
}

export interface ActiveDocumentGrantRow {
  userId: string
  role: DocumentRole
  grantedBy: string
  createdAt: Date
  expiresAt: Date | null
}

export interface InviteLinkRecord {
  id: string
  role: DocumentRole
  expiresAt: Date
  useCount: number
}

export interface ActiveInviteLinkRecord {
  id: string
  role: InviteLinkRole
  expiresAt: Date
  useCount: number
}

export interface PendingEmailInviteRecord {
  id: string
  email: string
  role: DocumentRole
  note: string | null
  expiresAt: Date
  createdAt: Date
}

export type InvitePreviewRecord =
  | {
      kind: 'link'
      id: string
      documentId: string
      role: DocumentRole
      createdBy: string
      expiresAt: Date
      revokedAt: Date | null
      metadata: ManagedDocumentMeta | null
      purged: boolean
    }
  | {
      kind: 'email'
      id: string
      documentId: string
      email: string
      role: DocumentRole
      invitedBy: string
      note: string | null
      expiresAt: Date
      acceptedAt: Date | null
      revokedAt: Date | null
      metadata: ManagedDocumentMeta | null
      purged: boolean
    }

export interface InviteDocumentSummary {
  documentId: string
  slug: string
  title: string | null
}

export interface PreparedPeopleRoster {
  newestEdit: DocumentEditorRow | null
  editorEntries: Array<{ userId: string; lastEditAt: Date | null; isOwner: boolean }>
  visitorEntries: Array<{ userId: string; lastSeenAt: string }>
  includeVisitors: boolean
  includeEmails: boolean
  includeManagerInvites: boolean
  grantUserIds: string[]
  profileIds: string[]
}

export interface LinkRedeemCandidate {
  id: string
  role: DocumentRole
  createdBy: string
  createdAt: Date
  expiresAt: Date
  revokedAt: Date | null
}

export interface EmailRedeemCandidate {
  id: string
  email: string
  role: DocumentRole
  invitedBy: string
  expiresAt: Date
  acceptedAt: Date | null
  revokedAt: Date | null
}

export type RedeemAbortOutcome = Exclude<
  RedeemInviteStoreOutcome,
  { status: 'grant-limit-exceeded' }
>

export type LinkRedeemDecision =
  | { action: 'abort'; outcome: RedeemAbortOutcome }
  | {
      action: 'grant'
      doc: ManagedDocumentMeta
      role: InviteLinkRole
      grantedBy: string
      inviteLinkId: string
    }

export type EmailRedeemDecision =
  | { action: 'abort'; outcome: RedeemAbortOutcome }
  | {
      action: 'accept-already-granted'
      inviteId: string
      outcome: { status: 'ok'; data: InviteRedeemResult }
    }
  | {
      action: 'grant'
      doc: ManagedDocumentMeta
      role: DocumentRole
      grantedBy: string
      emailInviteId: string
    }

type DocActor = { documentId: string; requesterId: string }
type Timed<T> = T & { now: Date }

export type RedeemInviteStoreOutcome =
  | { status: 'ok'; data: InviteRedeemResult }
  | { status: 'invalid' }
  | { status: 'document-unavailable' }
  | { status: 'email-mismatch-forbidden' }
  | { status: 'grant-limit-exceeded' }

export type InviteLinkStoreOutcome =
  | { status: 'ok'; link: ActiveInviteLinkRecord }
  | ManagerGateError
  | { status: 'role-not-above-floor' }

/** Implementations own ADR-0004 advisory locking, fail-closed mirror ordering, and post-commit effects. */
export interface SharingStorePort {
  readPeopleSnapshot: (args: Timed<DocActor & { isAnonymous: boolean }>) => Promise<
    | {
        status: 'ok'
        doc: PeopleSnapshotDocument
        generalAccess: GeneralAccess
        effectiveRole: AllowedEffectiveRole
        editors: DocumentEditorRow[]
        grants: ActiveDocumentGrantRow[]
        inviteLinks?: InviteLinkRecord[]
        pendingEmailInvites?: PendingEmailInviteRecord[]
      }
    | { status: 'not-found' }
    | { status: 'unavailable' }
    | { status: 'private-denied'; access: 'sign-in-required' | 'denied' }
  >
  updateGeneralAccess: (
    args: Timed<DocActor & { generalAccess: 'edit' | 'comment' | 'view' }>
  ) => Promise<UpdateGeneralAccessOutcome>
  transitionToInviteOnly: (
    args: Timed<DocActor & { keep: readonly KeepGrantEntry[] }>
  ) => Promise<InviteOnlyOutcome>
  upsertGrant: (
    args: Timed<DocActor & { targetUserId: string; role: DocumentRole }>
  ) => Promise<UpsertGrantOutcome>
  revokeGrant: (
    args: Timed<DocActor & { targetUserId: string; selfLeave: boolean }>
  ) => Promise<RevokeGrantOutcome>
  updateDocumentSettings: (
    args: DocActor & { agentAccessPolicy: AgentAccessPolicy }
  ) => Promise<UpdateDocumentSettingsOutcome>
  checkManagerAccess: (
    args: Timed<DocActor>
  ) => Promise<{ status: 'ok'; doc: ManagedDocumentMeta } | ManagerGateError>
  createOrGetInviteLink: (
    args: Timed<DocActor & { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }>
  ) => Promise<InviteLinkStoreOutcome>
  updateInviteLinkExpiry: (
    args: Timed<DocActor & { role: InviteLinkRole; expiryDays: InviteLinkExpiryDays }>
  ) => Promise<InviteLinkStoreOutcome | { status: 'link-not-found' }>
  resetInviteLink: (
    args: Timed<DocActor & { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }>
  ) => Promise<InviteLinkStoreOutcome>
  readInviteForPreview: (verified: VerifiedInviteToken) => Promise<InvitePreviewRecord | null>
  redeemInvite: (
    args: Timed<{
      verified: VerifiedInviteToken
      callerId: string
      callerEmail?: string | null
      confirmMismatch?: boolean
    }>
  ) => Promise<RedeemInviteStoreOutcome>
  grantMatchedEmailRecipient: (
    args: Timed<DocActor & { targetUserId: string; email: string; role: DocumentRole }>
  ) => Promise<
    | { status: 'granted'; doc: InviteDocumentSummary }
    | { status: 'skipped-self' }
    | { status: 'cap-reached' }
    | ManagerGateError
  >
  createPendingEmailInvite: (
    args: Timed<DocActor & { email: string; role: DocumentRole; note: string | null }>
  ) => Promise<
    | { status: 'invited'; inviteId: string; role: DocumentRole; doc: InviteDocumentSummary }
    | { status: 'already-pending'; inviteId: string; role: DocumentRole }
    | { status: 'cap-reached' }
    | ManagerGateError
  >
  findPendingEmailInviteForManager: (
    args: Timed<DocActor & { inviteId: string }>
  ) => Promise<
    | { status: 'ok'; invite: { id: string; email: string } }
    | { status: 'invite-not-found' }
    | ManagerGateError
  >
  extendPendingEmailInvite: (args: Timed<DocActor & { inviteId: string }>) => Promise<
    | {
        status: 'ok'
        doc: InviteDocumentSummary
        invite: {
          id: string
          email: string
          role: DocumentRole
          expiresAt: Date
          note: string | null
        }
        extendedAt: Date
      }
    | { status: 'invite-not-found' }
    | ManagerGateError
  >
  updateEmailInviteRole: (
    args: Timed<DocActor & { inviteId: string; role: DocumentRole }>
  ) => Promise<UpdateEmailInviteOutcome>
  revokeEmailInvite: (
    args: Timed<DocActor & { inviteId: string }>
  ) => Promise<RevokeEmailInviteOutcome>
}

export interface DocumentSharingPorts {
  store: SharingStorePort
  directory: SharingDirectoryPort
  consumeRateLimit: ConsumeInviteRateLimit
  logger: Logger
  inviteLinkSecret?: string
  appUrl: string
  supabaseUrl?: string | null
  now?: () => Date
}

export interface DocumentSharingOperations {
  readPeople: (args: DocActor & { isAnonymous: boolean }) => Promise<ReadDocumentPeopleOutcome>
  updateGeneralAccess: (
    args: DocActor & { generalAccess: 'edit' | 'comment' | 'view' }
  ) => Promise<UpdateGeneralAccessOutcome>
  transitionToInviteOnly: (
    args: DocActor & { keep: readonly KeepGrantEntry[] }
  ) => Promise<InviteOnlyOutcome>
  upsertGrant: (
    args: DocActor & { targetUserId: string; role: DocumentRole }
  ) => Promise<UpsertGrantOutcome>
  revokeGrant: (
    args: DocActor & { targetUserId: string; selfLeave: boolean }
  ) => Promise<RevokeGrantOutcome>
  updateDocumentSettings: (
    args: DocActor & { agentAccessPolicy: AgentAccessPolicy }
  ) => Promise<UpdateDocumentSettingsOutcome>
  createOrGetInviteLink: (
    args: DocActor & { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }
  ) => Promise<CreateOrGetInviteLinkOutcome>
  updateInviteLinkExpiry: (
    args: DocActor & { role: InviteLinkRole; expiryDays: InviteLinkExpiryDays }
  ) => Promise<UpdateInviteLinkOutcome>
  resetInviteLink: (
    args: DocActor & { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }
  ) => Promise<ResetInviteLinkOutcome>
  previewInvite: (args: {
    token: string
    rateLimitKey: string
    callerEmail?: string | null
    isAnonymous?: boolean
  }) => Promise<PreviewInviteOutcome>
  redeemInvite: (args: {
    token: string
    callerId: string
    callerEmail?: string | null
    confirmMismatch?: boolean
  }) => Promise<RedeemInviteOutcome>
  createEmailInvites: (
    args: DocActor & {
      requesterEmail?: string | null
      emails: readonly string[]
      role: DocumentRole
      note?: string
      notify: boolean
    }
  ) => Promise<CreateEmailInvitesOutcome>
  resendEmailInvite: (args: DocActor & { inviteId: string }) => Promise<ResendEmailInviteOutcome>
  updateEmailInviteRole: (
    args: DocActor & { inviteId: string; role: DocumentRole }
  ) => Promise<UpdateEmailInviteOutcome>
  revokeEmailInvite: (args: DocActor & { inviteId: string }) => Promise<RevokeEmailInviteOutcome>
}

export interface SharingRouterDeps {
  operations: DocumentSharingOperations
  logger: Logger
  requireUser?: MiddlewareHandler
  optionalUser?: MiddlewareHandler
}

export interface InitDeps {
  prisma?: PrismaClient
  logger: Logger
  operations?: DocumentSharingOperations
  store?: SharingStorePort
  requireUser?: MiddlewareHandler
  optionalUser?: MiddlewareHandler
  redis?: RedisClient | null
  consumeRateLimit?: ConsumeInviteRateLimit
  inviteLinkSecret?: string
  appUrl?: string
  supabaseUrl?: string | null
  directory?: Partial<SharingDirectoryPort>
  mirror?: Partial<SharingMirrorDeps>
  stampMembersLeft?: StampMembersLeft
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
  forgetPadCards?: (slug: string) => Promise<void>
  now?: () => Date
}

export interface InitResult {
  router: Hono
}

export type ReadDocumentPeopleOutcome =
  | { status: 'ok'; data: DocumentSharingPeopleResult }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'private-denied'; access: 'sign-in-required' | 'denied' }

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
  | OwnerGateError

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
  | OwnerGateError
  | { status: 'grant-limit-exceeded' }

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
  | ManagerGateError
  | { status: 'owner-immutable' }
  | { status: 'grant-limit-exceeded' }

export type RevokeGrantOutcome =
  | { status: 'ok'; data: { documentId: string; userId: string; revoked: true } }
  | ManagerGateError
  | { status: 'grant-not-found' }
  | { status: 'owner-immutable' }

export type UpdateDocumentSettingsOutcome =
  { status: 'ok'; data: { agentAccessPolicy: AgentAccessPolicy } } | OwnerGateError

export type CreateOrGetInviteLinkOutcome =
  | { status: 'ok'; data: DocumentInviteLinkView }
  | { status: 'unconfigured' }
  | ManagerGateError
  | { status: 'role-not-above-floor' }

export type UpdateInviteLinkOutcome = CreateOrGetInviteLinkOutcome | { status: 'link-not-found' }
export type ResetInviteLinkOutcome = CreateOrGetInviteLinkOutcome | RateLimitFailureOutcome

export type PreviewInviteOutcome =
  | { status: 'ok'; data: InvitePreviewResult }
  | { status: 'unconfigured' }
  | { status: 'invalid' }
  | RateLimitFailureOutcome

export type RedeemInviteOutcome =
  RedeemInviteStoreOutcome | { status: 'unconfigured' } | RateLimitFailureOutcome

export type CreateEmailInvitesOutcome =
  | { status: 'ok'; data: { results: EmailInviteItemResult[] } }
  | { status: 'unconfigured' }
  | ManagerGateError
  | RateLimitFailureOutcome

export type ResendEmailInviteOutcome =
  | { status: 'ok'; data: EmailInviteSummary }
  | { status: 'unconfigured' }
  | { status: 'invite-not-found' }
  | { status: 'mail-unavailable' }
  | { status: 'suppressed' }
  | ManagerGateError
  | RateLimitFailureOutcome

export type UpdateEmailInviteOutcome =
  { status: 'ok'; data: EmailInviteSummary } | { status: 'invite-not-found' } | ManagerGateError

export type RevokeEmailInviteOutcome =
  { status: 'ok'; data: { revoked: true } } | { status: 'invite-not-found' } | ManagerGateError
