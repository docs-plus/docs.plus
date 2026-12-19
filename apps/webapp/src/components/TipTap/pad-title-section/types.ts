import type {
  DocumentAccessRequest,
  DocumentChatBan,
  DocumentEditorPerson,
  DocumentInviteLink,
  DocumentInviteLinkRole,
  DocumentOwnershipTransfer,
  DocumentPeopleData,
  DocumentPersonProfile,
  DocumentSharingGrant,
  DocumentVisitorPerson,
  PendingEmailInvite
} from '@hooks/useDocumentPeople'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import type { IconType } from 'react-icons'

export type {
  DocumentAccessRequest,
  DocumentChatBan,
  DocumentInviteLink,
  DocumentOwnershipTransfer,
  DocumentPersonProfile,
  DocumentSharingGrant,
  PendingEmailInvite
}
export type DocumentSharingData = DocumentPeopleData
export type InviteLinkRole = DocumentInviteLinkRole

export type SlugAvailabilityStatus = 'free' | 'own' | 'same' | 'taken' | 'reserved'

export interface SlugAvailabilityResult {
  name: string
  status: SlugAvailabilityStatus
}

export interface RenameSlugResult {
  slug: string
  previousSlug: string
}

export interface DocumentSettingsPatch {
  agentAccessPolicy?: DocumentAgentAccessPolicy
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
}

export type ShareTab = 'Share' | 'Publish'

export type SharePopoverView = 'overview' | 'sharingSettings' | 'compose' | 'accessRequests'

export type ShareSheetView =
  | { kind: 'overview' }
  | { kind: 'personAccess'; userId: string }
  | { kind: 'pendingDetail'; inviteId: string }
  | { kind: 'accessRequests' }
  | { kind: 'inviteLink' }
  | { kind: 'addPeople' }
  | { kind: 'generalAccess' }
  | { kind: 'switchInviteOnly' }
  | { kind: 'sharingSettings' }

export type InviteLinkExpiryDays = 1 | 7 | 30
export type GrantExpiryPresetDays = 7 | 30 | 90

export interface InitiateOwnershipTransferInput {
  targetUserId?: string
  email?: string
}

type EmailInviteItemStatus =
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
  role?: DocumentGrantRole
  inviteId?: string
}

export interface SendEmailInvitesResponse {
  results: EmailInviteItemResult[]
}

export interface EmailInviteSummary {
  id: string
  email: string
  role: DocumentGrantRole
  expiresAt: string
}

export interface EmailChip {
  id: string
  email: string
  valid: boolean
}

export interface InviteLinkRoleOption {
  value: InviteLinkRole
  label: string
  phrase: string
}

export interface InviteLinkExpiryOption {
  value: InviteLinkExpiryDays
  label: string
}

export type RecentEditorChoice = 'edit' | 'comment' | 'view' | 'remove'
export type RecentVisitorChoice = 'remove' | 'comment' | 'view'

export interface SwitchInviteOnlyKeepEntry {
  userId: string
  role: DocumentGrantRole
}

export interface RecentSwitchGroups {
  recentEditors: DocumentEditorPerson[]
  recentVisitors: DocumentVisitorPerson[]
  existingGrantCount: number
}

export interface ShareTarget {
  label: string
  icon: IconType
  color: string
  /** Both arguments arrive already URI-encoded. */
  href: (url: string, title: string) => string
  newTab: boolean
}

export interface GeneralAccessOption {
  value: DocumentGeneralAccess
  label: string
  helper: string
}

export interface AgentAccessPolicyOption {
  value: DocumentAgentAccessPolicy
  label: string
  description: string
}

export interface ShareRadioOption<T extends string> {
  value: T
  label: string
  description?: string
  hint?: string
  icon?: IconType
}

export type ShareSurfaceVariant = 'popover' | 'sheet'

export interface SendEmailInvitesInput {
  emails: string[]
  role: DocumentGrantRole
  note?: string
  notify: boolean
}

export type PendingInviteAction = 'role' | 'resend' | 'cancel' | null

export type ShareFooterPrimaryAction = 'invite-link' | 'copy-link'

export interface ShareFooterAction {
  primaryAction: ShareFooterPrimaryAction
  copyLinkVariant: 'success' | 'cancel' | 'primary'
}

export interface ShareDocumentState {
  id: string | undefined
  slug: string
  title: string
  shareUrl: string
  isOpenDocument: boolean
  showTabs: boolean
  visibleTab: ShareTab
  setActiveTab: (tab: ShareTab) => void
  linkCopied: boolean
  copyLinkVariant: 'success' | 'cancel' | 'primary'
  footerPrimaryAction: ShareFooterPrimaryAction
  canNativeShare: boolean
  copyLink: () => void
  nativeShare: () => void
  signIn: () => void
}

export interface SharePeopleState {
  isSignedIn: boolean
  isAuthServiceAvailable: boolean
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  retry: () => void
  viewerId: string | undefined
  ownerId: string | null | undefined
  ownerProfile: DocumentPersonProfile | null
  ownerName: string
  count: number
  grants: readonly DocumentSharingGrant[]
  pendingInvites: readonly PendingEmailInvite[]
  chatBans: readonly DocumentChatBan[]
  accessRequests: readonly DocumentAccessRequest[]
  pendingTransfer: DocumentOwnershipTransfer | null
  hasCollaboratorEmails: boolean
  hasActiveSelfGrant: boolean
  grantBusy: boolean
  isUnbanningChatUser: boolean
  isHandlingAccessRequest: boolean
  isUpdatingTransfer: boolean
  pendingAction: PendingInviteAction
  isSendingInvites: boolean
  copyEmails: () => void
  leaveDocument: () => void
  sendInvites: (input: SendEmailInvitesInput) => Promise<boolean>
  updateGrantRole: (
    grant: DocumentSharingGrant,
    role: DocumentGrantRole,
    expiresAt?: string | null
  ) => Promise<boolean>
  updateGrantExpiry: (grant: DocumentSharingGrant, expiresAt: string | null) => Promise<boolean>
  removeGrant: (grant: DocumentSharingGrant, onRemoved?: () => void) => void
  unbanFromChat: (ban: DocumentChatBan) => Promise<boolean>
  approveAccessRequest: (requestId: string, role: DocumentGrantRole) => Promise<boolean>
  declineAccessRequest: (requestId: string) => Promise<boolean>
  initiateOwnershipTransfer: (input: InitiateOwnershipTransferInput) => Promise<boolean>
  cancelOwnershipTransfer: () => Promise<boolean>
  acceptOwnershipTransfer: () => Promise<boolean>
  declineOwnershipTransfer: () => Promise<boolean>
  updatePendingRole: (inviteId: string, role: DocumentGrantRole) => Promise<boolean>
  resendPending: (inviteId: string) => Promise<void>
  cancelPending: (inviteId: string) => Promise<boolean>
}

export interface ShareAccessState {
  general: DocumentGeneralAccess
  isOwner: boolean
  canManage: boolean
  isUpdatingGeneral: boolean
  isSwitchingToInviteOnly: boolean
  recentSwitchGroups: RecentSwitchGroups
  changeGeneral: (
    next: DocumentGeneralAccess,
    callbacks?: {
      onSwitchInviteOnly?: () => void
      onUpdated?: () => void
    }
  ) => void
  confirmSwitchToInviteOnly: (
    editorChoice: RecentEditorChoice,
    visitorChoice: RecentVisitorChoice
  ) => Promise<boolean>
  agentPolicy: DocumentAgentAccessPolicy
  disableViewerExport: boolean
  allowVisitorCopy: boolean
  isUpdatingAgentPolicy: boolean
  isUpdatingSettings: boolean
  updateAgentPolicy: (next: DocumentAgentAccessPolicy) => void
  updateSettings: (patch: DocumentSettingsPatch) => void
  checkSlugAvailability: (name: string, signal?: AbortSignal) => Promise<SlugAvailabilityResult>
  renameSlug: (name: string) => Promise<RenameSlugResult | null>
  isRenamingSlug: boolean
}

export interface ShareInviteLinkState {
  allowedRoles: readonly InviteLinkRoleOption[]
  primaryLink: DocumentInviteLink | null
  activeRole: InviteLinkRole | null
  activeLink: DocumentInviteLink | null
  activeExpiry: InviteLinkExpiryDays
  copied: boolean
  busy: boolean
  isCreating: boolean
  isResetting: boolean
  copy: () => Promise<boolean>
  selectRole: (role: InviteLinkRole) => void
  selectExpiry: (days: InviteLinkExpiryDays) => void
  reset: () => void
}

export interface ShareSurfaceState {
  document: ShareDocumentState
  people: SharePeopleState
  access: ShareAccessState
  inviteLink: ShareInviteLinkState
}
