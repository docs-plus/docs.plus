import type {
  AllowedEffectiveRole,
  DocumentRole,
  GeneralAccess,
  InviteLinkRole,
  ManagedDocumentMeta
} from '../../../lib/documentAccess'
import type { CancelledOwnershipTransfer } from '../../../lib/documentAccessTransactions'
import type {
  AcceptedOwnershipTransferSummary,
  AccessRequestRole,
  ActiveInviteLinkRecord,
  DocumentAccessRequestRow,
  DocumentAccessRequestView,
  DocumentChatBanView,
  DocumentInviteLinkView,
  DocumentOwnershipTransferRow,
  DocumentSettingsData,
  DocumentSharingPeopleResult,
  EmailInviteItemResult,
  EmailInviteSummary,
  InviteDocumentSummary,
  InvitePreviewResult,
  InviteRedeemResult,
  ManagerGateError,
  OwnerGateError,
  RateLimitFailureOutcome
} from './models'

export type AccessRequestResolveError =
  ManagerGateError | { status: 'request-not-found' } | { status: 'already-handled' }

export type TransferMutationError =
  | { status: 'invalid' }
  | { status: 'document-unavailable' }
  | { status: 'email-mismatch-forbidden' }

export type RedeemInviteStoreOutcome =
  | {
      status: 'ok'
      data: InviteRedeemResult
      acceptedTransfer?: AcceptedOwnershipTransferSummary
    }
  | TransferMutationError
  | { status: 'grant-limit-exceeded' }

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

export type InviteLinkStoreOutcome =
  | { status: 'ok'; link: ActiveInviteLinkRecord }
  | ManagerGateError
  | { status: 'role-not-above-floor' }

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
        expiresAt: string | null
      }
    }
  | ManagerGateError
  | { status: 'owner-immutable' }
  | { status: 'invalid-expiry' }
  | { status: 'grant-limit-exceeded' }

export type RevokeGrantOutcome =
  | { status: 'ok'; data: { documentId: string; userId: string; revoked: true } }
  | ManagerGateError
  | { status: 'grant-not-found' }
  | { status: 'owner-immutable' }

export type RevokeGrantStoreOutcome =
  | {
      status: 'ok'
      data: { documentId: string; userId: string; revoked: true }
      cancelledTransfers?: CancelledOwnershipTransfer[]
    }
  | Exclude<RevokeGrantOutcome, { status: 'ok' }>

export type UpdateDocumentSettingsOutcome =
  { status: 'ok'; data: DocumentSettingsData } | OwnerGateError

export type ListChatBansOutcome =
  { status: 'ok'; data: { chatBans: DocumentChatBanView[] } } | ManagerGateError

export type BanChatUserOutcome =
  | {
      status: 'ok'
      data: { documentId: string; userId: string; bannedBy: string | null; createdAt: string }
    }
  | ManagerGateError
  | { status: 'invite-only-document' }
  | { status: 'owner-immutable' }
  | { status: 'self-ban-forbidden' }

export type UnbanChatUserOutcome =
  { status: 'ok'; data: { documentId: string; userId: string; unbanned: true } } | ManagerGateError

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
  | { status: 'ok'; data: InviteRedeemResult }
  | TransferMutationError
  | { status: 'grant-limit-exceeded' }
  | { status: 'unconfigured' }
  | RateLimitFailureOutcome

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

export type CreateAccessRequestStoreOutcome =
  | {
      status: 'ok'
      created: boolean
      request: DocumentAccessRequestRow
      doc: InviteDocumentSummary & { ownerId: string }
      managerIds: string[]
    }
  | { status: 'not-found' }
  | { status: 'already-has-access' }
  | { status: 'cooldown-active'; cooldownUntil: Date }

export type CreateAccessRequestOutcome =
  | {
      status: 'ok'
      data: {
        id: string
        status: 'pending'
        requestedRole: AccessRequestRole
        createdAt: string
      }
    }
  | { status: 'not-found' }
  | { status: 'already-has-access' }
  | { status: 'cooldown-active'; cooldownUntil: string; retryAfter: number }
  | RateLimitFailureOutcome

export type ListAccessRequestsOutcome =
  { status: 'ok'; data: { accessRequests: DocumentAccessRequestView[] } } | ManagerGateError

export type ApproveAccessRequestError =
  AccessRequestResolveError | { status: 'owner-immutable' } | { status: 'grant-limit-exceeded' }

export type ApproveAccessRequestStoreOutcome =
  | {
      status: 'ok'
      doc: InviteDocumentSummary
      requestId: string
      requesterUserId: string
      role: DocumentRole
    }
  | ApproveAccessRequestError

export type ApproveAccessRequestOutcome =
  | {
      status: 'ok'
      data: {
        id: string
        documentId: string
        requesterUserId: string
        role: DocumentRole
        status: 'approved'
      }
    }
  | ApproveAccessRequestError

export type DeclineAccessRequestStoreOutcome =
  | {
      status: 'ok'
      doc: InviteDocumentSummary
      requestId: string
      requesterUserId: string
      cooldownUntil: Date
    }
  | AccessRequestResolveError

export type DeclineAccessRequestOutcome =
  | {
      status: 'ok'
      data: {
        id: string
        documentId: string
        status: 'declined'
        cooldownUntil: string
      }
    }
  | AccessRequestResolveError

export type CreateOwnershipTransferStoreOutcome =
  | {
      status: 'ok'
      transfer: DocumentOwnershipTransferRow
      doc: InviteDocumentSummary
    }
  | OwnerGateError
  | { status: 'transfer-already-pending' }
  | { status: 'self-transfer-forbidden' }

export type CreateOwnershipTransferOutcome =
  | {
      status: 'ok'
      data: {
        id: string
        documentId: string
        fromOwnerId: string
        toUserId: string | null
        toEmail: string
        expiresAt: string
        createdAt: string
      }
    }
  | ManagerGateError
  | { status: 'unconfigured' }
  | { status: 'invalid-target' }
  | { status: 'suppressed' }
  | { status: 'transfer-already-pending' }
  | { status: 'self-transfer-forbidden' }
  | RateLimitFailureOutcome

export type CancelOwnershipTransferStoreOutcome =
  | {
      status: 'ok'
      transfer: DocumentOwnershipTransferRow
      doc: InviteDocumentSummary
    }
  | OwnerGateError
  | { status: 'transfer-not-found' }

export type CancelOwnershipTransferOutcome =
  { status: 'ok'; data: { cancelled: true } } | OwnerGateError | { status: 'transfer-not-found' }

export type AcceptOwnershipTransferStoreOutcome =
  | {
      status: 'ok'
      data: AcceptedOwnershipTransferSummary & { newOwnerId: string }
    }
  | TransferMutationError

export type AcceptOwnershipTransferOutcome =
  | {
      status: 'ok'
      data: {
        status: 'accepted'
        documentId: string
        slug: string
        ownerId: string
      }
    }
  | TransferMutationError

export type DeclineOwnershipTransferStoreOutcome =
  ({ status: 'ok' } & AcceptedOwnershipTransferSummary) | TransferMutationError

export type DeclineOwnershipTransferOutcome =
  { status: 'ok'; data: { status: 'declined'; documentId: string } } | TransferMutationError

export type DeclineInviteOutcome =
  DeclineOwnershipTransferOutcome | { status: 'unconfigured' } | RateLimitFailureOutcome
