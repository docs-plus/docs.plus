import type {
  DocumentEditorPerson,
  DocumentInviteLink,
  DocumentInviteLinkRole,
  DocumentPeopleData,
  DocumentPersonProfile,
  DocumentSharingGrant,
  DocumentVisitorPerson,
  PendingEmailInvite
} from '@hooks/useDocumentPeople'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import type { IconType } from 'react-icons'

export type { DocumentInviteLink, DocumentPersonProfile, DocumentSharingGrant, PendingEmailInvite }
export type DocumentSharingData = DocumentPeopleData
export type InviteLinkRole = DocumentInviteLinkRole

export type ShareTab = 'Share' | 'Publish'

export type SharePopoverView = 'overview' | 'sharingSettings' | 'compose'

export type ShareSheetView =
  | { kind: 'overview' }
  | { kind: 'personAccess'; userId: string }
  | { kind: 'pendingDetail'; inviteId: string }
  | { kind: 'inviteLink' }
  | { kind: 'addPeople' }
  | { kind: 'generalAccess' }
  | { kind: 'switchInviteOnly' }
  | { kind: 'sharingSettings' }

export type InviteLinkExpiryDays = 1 | 7 | 30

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

export interface ShareDocumentState {
  id: string | undefined
  title: string
  shareUrl: string
  isOpenDocument: boolean
  showTabs: boolean
  visibleTab: ShareTab
  setActiveTab: (tab: ShareTab) => void
  linkCopied: boolean
  copyLinkVariant: 'success' | 'cancel' | 'primary'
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
  hasCollaboratorEmails: boolean
  hasActiveSelfGrant: boolean
  grantBusy: boolean
  pendingAction: PendingInviteAction
  isSendingInvites: boolean
  copyEmails: () => void
  leaveDocument: () => void
  sendInvites: (input: SendEmailInvitesInput) => Promise<boolean>
  updateGrantRole: (grant: DocumentSharingGrant, role: DocumentGrantRole) => Promise<boolean>
  removeGrant: (grant: DocumentSharingGrant, onRemoved?: () => void) => void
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
  isUpdatingAgentPolicy: boolean
  updateAgentPolicy: (next: DocumentAgentAccessPolicy) => void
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
