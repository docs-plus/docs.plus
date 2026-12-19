import {
  type AgentAccessPolicy,
  type AllowedEffectiveRole,
  type DocumentRole,
  type GeneralAccess,
  type InviteLinkRole,
  type KeepGrantEntry,
  type ManagedDocumentMeta,
  MAX_DOCUMENT_GRANTS
} from '../../../lib/documentAccess'
import type { StampMembersLeft } from '../../../lib/documentAccessMirror'
import type { ProfileLite } from '../../../lib/profiles'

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
export const ACCESS_REQUEST_COOLDOWN_DAYS = 7
export const OWNERSHIP_TRANSFER_TTL_DAYS = 7
export const MAX_GRANT_EXPIRY_DAYS = 365

export type InviteLinkExpiryDays = 1 | 7 | 30
export type AccessRequestRole = 'edit' | 'comment' | 'view'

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

export interface DocumentChatBanRow {
  userId: string
  bannedBy: string | null
  createdAt: string
}

export interface DocumentChatBanView extends DocumentChatBanRow {
  profile: ProfileLite | null
}

export interface DocumentAccessRequestRow {
  id: string
  requesterUserId: string
  requestedRole: AccessRequestRole
  message: string | null
  createdAt: Date
}

export interface DocumentAccessRequestView {
  id: string
  requesterUserId: string
  requestedRole: AccessRequestRole
  message: string | null
  createdAt: string
  profile: ProfileLite | null
  email?: string | null
}

export interface DocumentOwnershipTransferRow {
  id: string
  documentId: string
  fromOwnerId: string
  toUserId: string | null
  toEmail: string
  expiresAt: Date
  createdAt: Date
}

export interface DocumentOwnershipTransferView {
  id: string
  fromOwnerId: string
  toUserId: string | null
  toEmail: string
  expiresAt: string
  createdAt: string
  fromOwnerProfile?: ProfileLite | null
  toProfile?: ProfileLite | null
  isRecipient?: boolean
}

export interface AcceptedOwnershipTransferSummary {
  transferId: string
  documentId: string
  slug: string
  title: string | null
  fromOwnerId: string
}

export interface DocumentSettingsData {
  agentAccessPolicy: AgentAccessPolicy
  disableViewerExport: boolean
  allowVisitorCopy: boolean
}

export interface DocumentSettingsPatch {
  agentAccessPolicy?: AgentAccessPolicy
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
}

export interface DocumentSharingPeopleResult extends DocumentPeopleResult {
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  disableViewerExport: boolean
  allowVisitorCopy: boolean
  effectiveRole: AllowedEffectiveRole
  grants: DocumentGrantPerson[]
  inviteLinks?: DocumentInviteLinkView[]
  pendingEmailInvites?: PendingEmailInviteView[]
  chatBans?: DocumentChatBanView[]
  accessRequests?: DocumentAccessRequestView[]
  pendingTransfer?: DocumentOwnershipTransferView | null
}

export interface InvitePreviewResult {
  kind: 'link' | 'email' | 'transfer'
  documentId: string
  slug: string
  title: string
  role: DocumentRole | 'owner'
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
  | 'linkReset'
  | 'preview'
  | 'redeem'
  | 'emailInvite'
  | 'emailResend'
  | 'accessRequest'
  | 'ownershipTransfer'

export interface InviteRateLimitSpec {
  points: number
  duration: number
  keyPrefix: string
}

export type InviteRateLimitOutcome =
  { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }

export type RateLimitFailureOutcome =
  { status: 'rate-limited'; retryAfter: number } | { status: 'rate-limit-unavailable' }

export interface MatchedEmailUser {
  id: string
  email: string
  emailReenabledAt: string | null
}

export type VerifiedInviteToken =
  { kind: 'link'; id: string } | { kind: 'email'; id: string } | { kind: 'transfer'; id: string }

export type OwnerGateError =
  { status: 'not-found' } | { status: 'open-document' } | { status: 'forbidden' }

export type ManagerGateError = OwnerGateError | { status: 'unavailable' }

export interface PeopleSnapshotDocument {
  documentId: string
  ownerId: string | null
  generalAccess: GeneralAccess
  agentAccessPolicy: AgentAccessPolicy
  disableViewerExport: boolean
  allowVisitorCopy: boolean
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
  | {
      kind: 'transfer'
      id: string
      documentId: string
      fromOwnerId: string
      toUserId: string | null
      toEmail: string
      expiresAt: Date
      acceptedAt: Date | null
      declinedAt: Date | null
      cancelledAt: Date | null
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
