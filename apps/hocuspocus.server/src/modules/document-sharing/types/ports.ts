import type { Hono, MiddlewareHandler } from 'hono'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../../generated/prisma/client'
import type { DocumentAccessEvent } from '../../../lib/accessRealtime'
import type {
  AllowedEffectiveRole,
  DocumentRole,
  GeneralAccess,
  InviteLinkRole,
  KeepGrantEntry,
  ManagedDocumentMeta
} from '../../../lib/documentAccess'
import type { AccessMirrorDeps, StampMembersLeft } from '../../../lib/documentAccessMirror'
import type { GetOwnerProfiles } from '../../../lib/profiles'
import type { EmailJobData } from '../../../types/email.types'
import type { RedisClient } from '../../../types/redis.types'
import type {
  AccessRequestRole,
  ActiveDocumentGrantRow,
  DocumentAccessRequestRow,
  DocumentChatBanRow,
  DocumentEditorRow,
  DocumentOwnershipTransferRow,
  DocumentSettingsPatch,
  InviteDocumentSummary,
  InviteLinkExpiryDays,
  InviteLinkRecord,
  InvitePreviewRecord,
  InviteRateLimitBucket,
  InviteRateLimitOutcome,
  ManagerGateError,
  MatchedEmailUser,
  PendingEmailInviteRecord,
  PeopleSnapshotDocument,
  VerifiedInviteToken,
  WorkspaceMemberVisitRow
} from './models'
import type {
  AcceptOwnershipTransferOutcome,
  AcceptOwnershipTransferStoreOutcome,
  ApproveAccessRequestOutcome,
  ApproveAccessRequestStoreOutcome,
  BanChatUserOutcome,
  CancelOwnershipTransferOutcome,
  CancelOwnershipTransferStoreOutcome,
  CreateAccessRequestOutcome,
  CreateAccessRequestStoreOutcome,
  CreateEmailInvitesOutcome,
  CreateOrGetInviteLinkOutcome,
  CreateOwnershipTransferOutcome,
  CreateOwnershipTransferStoreOutcome,
  DeclineAccessRequestOutcome,
  DeclineAccessRequestStoreOutcome,
  DeclineInviteOutcome,
  DeclineOwnershipTransferOutcome,
  DeclineOwnershipTransferStoreOutcome,
  InviteLinkStoreOutcome,
  InviteOnlyOutcome,
  ListAccessRequestsOutcome,
  ListChatBansOutcome,
  PreviewInviteOutcome,
  ReadDocumentPeopleOutcome,
  RedeemInviteOutcome,
  RedeemInviteStoreOutcome,
  ResendEmailInviteOutcome,
  ResetInviteLinkOutcome,
  RevokeEmailInviteOutcome,
  RevokeGrantOutcome,
  RevokeGrantStoreOutcome,
  UnbanChatUserOutcome,
  UpdateDocumentSettingsOutcome,
  UpdateEmailInviteOutcome,
  UpdateGeneralAccessOutcome,
  UpdateInviteLinkOutcome,
  UpsertGrantOutcome
} from './outcomes'

export type ConsumeInviteRateLimit = (
  bucket: InviteRateLimitBucket,
  key: string,
  points?: number
) => Promise<InviteRateLimitOutcome>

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
export type EnqueueSharingEmail = (data: EmailJobData, jobId?: string) => Promise<unknown>

export type ListChatBans = (documentId: string) => Promise<DocumentChatBanRow[]>
export type UpsertChatBan = (args: {
  documentId: string
  userId: string
  bannedBy: string
}) => Promise<DocumentChatBanRow>
export type DeleteChatBan = (args: { documentId: string; userId: string }) => Promise<void>

export type InsertSharingNotification = (args: {
  recipientUserId: string
  senderUserId: string
  type: 'access_request' | 'invitation'
  workspaceId: string
  messagePreview: string
  actionUrl: string
}) => Promise<void>

export interface SharingDirectoryPort {
  getProfiles: GetOwnerProfiles
  getWorkspaceMembers: GetWorkspaceMembers
  getUserEmails: GetUserEmails
  lookupUsersByEmail: LookupUsersByEmail
  getSuppressedEmails: GetSuppressedEmails
  validateEmails: ValidateEmailsFn
  enqueueEmail: EnqueueSharingEmail
  insertNotification: InsertSharingNotification
  listChatBans: ListChatBans
  upsertChatBan: UpsertChatBan
  deleteChatBan: DeleteChatBan
  stampChatBanMembersLeft: StampMembersLeft
}

export type SharingMirrorDeps = AccessMirrorDeps

type DocActor = { documentId: string; requesterId: string }
type Timed<T> = T & { now: Date }

/** Implementations own ADR-0004 advisory locking, fail-closed mirror ordering, and post-commit effects. */
export interface SharingStorePort {
  readPeopleSnapshot: (
    args: Timed<DocActor & { isAnonymous: boolean; callerEmail?: string | null }>
  ) => Promise<
    | {
        status: 'ok'
        doc: PeopleSnapshotDocument
        generalAccess: GeneralAccess
        effectiveRole: AllowedEffectiveRole
        editors: DocumentEditorRow[]
        grants: ActiveDocumentGrantRow[]
        inviteLinks?: InviteLinkRecord[]
        pendingEmailInvites?: PendingEmailInviteRecord[]
        accessRequests?: DocumentAccessRequestRow[]
        pendingTransfer?: DocumentOwnershipTransferRow | null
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
    args: Timed<DocActor & { targetUserId: string; role: DocumentRole; expiresAt?: Date | null }>
  ) => Promise<UpsertGrantOutcome>
  revokeGrant: (
    args: Timed<
      DocActor & { targetUserId: string; targetUserEmail?: string | null; selfLeave: boolean }
    >
  ) => Promise<RevokeGrantStoreOutcome>
  updateDocumentSettings: (
    args: DocActor & DocumentSettingsPatch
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
  createAccessRequestBySlug: (
    args: Timed<{
      slug: string
      requesterId: string
      requestedRole: AccessRequestRole
      message: string | null
    }>
  ) => Promise<CreateAccessRequestStoreOutcome>
  listPendingAccessRequests: (
    args: Timed<DocActor>
  ) => Promise<{ status: 'ok'; requests: DocumentAccessRequestRow[] } | ManagerGateError>
  approveAccessRequest: (
    args: Timed<DocActor & { requestId: string; role?: DocumentRole }>
  ) => Promise<ApproveAccessRequestStoreOutcome>
  declineAccessRequest: (
    args: Timed<DocActor & { requestId: string }>
  ) => Promise<DeclineAccessRequestStoreOutcome>
  createOwnershipTransfer: (
    args: Timed<DocActor & { toUserId: string | null; toEmail: string }>
  ) => Promise<CreateOwnershipTransferStoreOutcome>
  cancelOwnershipTransfer: (args: Timed<DocActor>) => Promise<CancelOwnershipTransferStoreOutcome>
  acceptOwnershipTransferByDoc: (
    args: Timed<{ documentId: string; callerId: string; callerEmail?: string | null }>
  ) => Promise<AcceptOwnershipTransferStoreOutcome>
  declineOwnershipTransferByDoc: (
    args: Timed<{ documentId: string; callerId: string; callerEmail?: string | null }>
  ) => Promise<DeclineOwnershipTransferStoreOutcome>
  declineOwnershipTransferById: (
    args: Timed<{ transferId: string; callerId: string; callerEmail?: string | null }>
  ) => Promise<DeclineOwnershipTransferStoreOutcome>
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
  readPeople: (
    args: DocActor & { isAnonymous: boolean; callerEmail?: string | null }
  ) => Promise<ReadDocumentPeopleOutcome>
  updateGeneralAccess: (
    args: DocActor & { generalAccess: 'edit' | 'comment' | 'view' }
  ) => Promise<UpdateGeneralAccessOutcome>
  transitionToInviteOnly: (
    args: DocActor & { keep: readonly KeepGrantEntry[] }
  ) => Promise<InviteOnlyOutcome>
  upsertGrant: (
    args: DocActor & { targetUserId: string; role: DocumentRole; expiresAt?: string | null }
  ) => Promise<UpsertGrantOutcome>
  revokeGrant: (
    args: DocActor & { targetUserId: string; selfLeave: boolean }
  ) => Promise<RevokeGrantOutcome>
  updateDocumentSettings: (
    args: DocActor & DocumentSettingsPatch
  ) => Promise<UpdateDocumentSettingsOutcome>
  listChatBans: (args: DocActor) => Promise<ListChatBansOutcome>
  banChatUser: (args: DocActor & { targetUserId: string }) => Promise<BanChatUserOutcome>
  unbanChatUser: (args: DocActor & { targetUserId: string }) => Promise<UnbanChatUserOutcome>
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
  declineInvite: (args: {
    token: string
    callerId: string
    callerEmail?: string | null
  }) => Promise<DeclineInviteOutcome>
  createAccessRequest: (args: {
    slug: string
    requesterId: string
    requesterEmail?: string | null
    requestedRole: AccessRequestRole
    message?: string
  }) => Promise<CreateAccessRequestOutcome>
  listAccessRequests: (args: DocActor) => Promise<ListAccessRequestsOutcome>
  approveAccessRequest: (
    args: DocActor & { requestId: string; role?: DocumentRole }
  ) => Promise<ApproveAccessRequestOutcome>
  declineAccessRequest: (
    args: DocActor & { requestId: string }
  ) => Promise<DeclineAccessRequestOutcome>
  createOwnershipTransfer: (
    args: DocActor & { requesterEmail?: string | null; targetUserId?: string; email?: string }
  ) => Promise<CreateOwnershipTransferOutcome>
  cancelOwnershipTransfer: (args: DocActor) => Promise<CancelOwnershipTransferOutcome>
  acceptOwnershipTransfer: (args: {
    documentId: string
    callerId: string
    callerEmail?: string | null
  }) => Promise<AcceptOwnershipTransferOutcome>
  declineOwnershipTransfer: (args: {
    documentId: string
    callerId: string
    callerEmail?: string | null
  }) => Promise<DeclineOwnershipTransferOutcome>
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
