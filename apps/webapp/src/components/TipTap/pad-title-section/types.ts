import type {
  DocumentEditorPerson,
  DocumentInviteLink,
  DocumentInviteLinkRole,
  DocumentPeopleData,
  DocumentSharingGrant,
  DocumentVisitorPerson,
  PendingEmailInvite
} from '@hooks/useDocumentPeople'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
import type { IconType } from 'react-icons'

export type { DocumentInviteLink, DocumentSharingGrant, PendingEmailInvite }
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
  shortLabel: string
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
