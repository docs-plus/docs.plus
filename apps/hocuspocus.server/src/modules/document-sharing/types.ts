import type { Hono, MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import type {
  DocumentPeopleResult,
  GetWorkspaceMembers
} from '../../api/services/documentPeople.service'
import type { PrismaClient } from '../../generated/prisma/client'
import type { DocumentAccessEvent } from '../../lib/accessRealtime'
import type {
  AgentAccessPolicy,
  AllowedEffectiveRole,
  DocumentRole,
  GeneralAccess
} from '../../lib/documentAccess'
import type {
  deleteDocumentAccessGrant,
  syncDocumentAccessGrants,
  upsertDocumentAccessGrant,
  writeDocumentAccessMirror
} from '../../lib/documentAccessMirror'
import type { GetOwnerProfiles, ProfileLite } from '../../lib/profiles'
import type { DocumentInviteEmailRequest } from '../../types/email.types'
import type { RedisClient } from '../../types/redis.types'

export const MAX_DOCUMENT_GRANTS = 200
export const MAX_EMAIL_INVITES_PER_REQUEST = 10
export const MAX_EMAIL_INVITES_PER_HOUR = 30
export const MAX_PENDING_EMAIL_INVITES = 50
export const EMAIL_INVITE_TTL_DAYS = 14
export const INVITE_LINK_DEFAULT_EXPIRY_DAYS = 7

export type { AgentAccessPolicy }
export type InviteLinkRole = 'edit' | 'comment' | 'view'
export type InviteLinkExpiryDays = 1 | 7 | 30

export interface DocumentGrantPerson {
  userId: string
  role: DocumentRole
  email?: string | null
  profile: ProfileLite | null
  grantedBy: string
  createdAt: string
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

export interface KeepGrantEntry {
  userId: string
  role: DocumentRole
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

export type GetUserEmails = (userIds: string[]) => Promise<Map<string, string | null>>

export type StampMembersLeft = (args: {
  documentId: string
  userIds?: readonly string[]
  keepUserIds?: readonly string[]
  now: Date
}) => Promise<void>

export interface SharingMirrorDeps {
  writeDocumentAccess: typeof writeDocumentAccessMirror
  upsertGrant: typeof upsertDocumentAccessGrant
  deleteGrant: typeof deleteDocumentAccessGrant
  syncGrants: typeof syncDocumentAccessGrants
}

export interface InitDeps {
  prisma: PrismaClient
  logger: Logger
  requireUser?: MiddlewareHandler
  optionalUser?: MiddlewareHandler
  redis?: RedisClient | null
  consumeRateLimit?: ConsumeInviteRateLimit
  inviteLinkSecret?: string
  appUrl?: string
  getOwnerProfiles?: GetOwnerProfiles
  getWorkspaceMembers?: GetWorkspaceMembers
  getUserEmails?: GetUserEmails
  lookupUsersByEmail?: LookupUsersByEmail
  getSuppressedEmails?: GetSuppressedEmails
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
