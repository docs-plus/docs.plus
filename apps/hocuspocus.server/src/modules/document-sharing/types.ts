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

export type InviteRateLimitOutcome =
  { kind: 'allowed' } | { kind: 'limited'; retryAfter: number } | { kind: 'unavailable' }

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

/** Cohesive user-directory adapter for Supabase profile, membership, email, and suppression reads. */
export interface SharingDirectory {
  getProfiles: GetOwnerProfiles
  getWorkspaceMembers: GetWorkspaceMembers
  getUserEmails: GetUserEmails
  lookupUsersByEmail: LookupUsersByEmail
  getSuppressedEmails: GetSuppressedEmails
}

export type SharingMirrorDeps = AccessMirrorDeps

export interface InitDeps {
  prisma: PrismaClient
  logger: Logger
  requireUser?: MiddlewareHandler
  optionalUser?: MiddlewareHandler
  redis?: RedisClient | null
  consumeRateLimit?: ConsumeInviteRateLimit
  inviteLinkSecret?: string
  appUrl?: string
  directory?: Partial<SharingDirectory>
  validateEmails?: ValidateEmailsFn
  enqueueInviteEmail?: EnqueueInviteEmail
  mirror?: Partial<SharingMirrorDeps>
  stampMembersLeft?: StampMembersLeft
  publishAccessEvent?: (event: DocumentAccessEvent) => Promise<{ delivered: boolean }>
  forgetPadCards?: (slug: string) => Promise<void>
  now?: () => Date
}

export interface InitResult {
  router: Hono
}
