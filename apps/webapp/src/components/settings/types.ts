import type { LinkItem, LinkMetadata } from '@types'
import { LinkType } from '@types'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'
import type { IconType } from 'react-icons'

export type { LinkItem, LinkMetadata }
export { LinkType }

export type SupportInk = 'accent' | 'warning' | 'error'

export type SupportRow =
  | {
      kind: 'link'
      href: string
      label: string
      icon: IconType
      ink: SupportInk
      burst?: 'star'
    }
  | {
      kind: 'action'
      label: string
      icon: IconType
      ink: SupportInk
    }

export type TabType =
  'profile' | 'documents' | 'appearance' | 'security' | 'notifications' | 'connected-apps'

export type DocumentSortKey =
  'updatedAt_desc' | 'createdAt_desc' | 'lastOpenedAt_desc' | 'title_asc' | 'title_desc'

export interface OwnedDocument {
  documentId: string
  slug: string
  title: string | null
  readOnly: boolean
  isPrivate: boolean
  generalAccess?: DocumentGeneralAccess
  myRole?: DocumentGrantRole
  disableViewerExport?: boolean
  allowVisitorCopy?: boolean
  updatedAt: string
  createdAt: string
  // Owned rows in an owner list only. Non-owned rows omit or null it.
  lastOpenedAt?: string | null
  // Populated only in the Trash view (soft-deleted rows); null/absent on live docs.
  deletedAt?: string | null
  // Owned and shared rows in live lists. Favorites sit first. Trash omits this.
  isFavorite?: boolean
  // Null on an ownerless pad. `isOwner` is ownerId === the caller; an old server omits it.
  ownerId?: string | null
  isOwner?: boolean
  // Set when the row has an owner whose profile resolves.
  owner?: DocumentOwner
  ownerDisplay?: DocumentOwnerDisplay | null
  // Every live-list scope and Owner Trash. Omitted or null = never extracted. `{ heading: null, lines: [] }` = empty or failed extract.
  preview?: DocumentGridPreview | null
}

/** The server folds `full_name` into `display_name`, so this is the name to show. */
export type DocumentOwner = {
  id: string
  display_name: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
}

/** Owner identity returned on shared document rows without exposing Visitor rosters. */
export type DocumentOwnerDisplay = {
  id: string
  username?: string | null
  full_name?: string | null
  display_name?: string | null
  avatar_url?: string | null
  avatar_updated_at?: string | null
}

export type DocumentGridPreview = {
  heading: string | null
  lines: string[]
  list?: string[]
  imageSrc?: string
}

export type DocumentsPage = { docs: OwnedDocument[]; total: number }

export type DocumentRowAccessBadge =
  | { kind: 'invite'; label: 'Invite only' }
  | { kind: 'comment'; label: 'Can comment' }
  | { kind: 'view'; label: 'Can view' }
  | null

export type DocumentRowSource = Pick<
  OwnedDocument,
  | 'title'
  | 'slug'
  | 'isFavorite'
  | 'isPrivate'
  | 'readOnly'
  | 'generalAccess'
  | 'myRole'
  | 'isOwner'
> &
  Partial<
    Pick<OwnedDocument, 'owner' | 'ownerDisplay' | 'disableViewerExport' | 'allowVisitorCopy'>
  >

export interface DocumentRowProjection {
  displayName: string
  isOwner: boolean
  isShared: boolean
  generalAccess: DocumentGeneralAccess
  isInviteOnly: boolean
  /** Distinct access icon badge: Invite only on any row; Can comment / Can view on non-shared rows. */
  accessBadge: DocumentRowAccessBadge
  roleLabel: string | null
  ownerName: string | null
  isFavorite: boolean
  canRename: boolean
  canDelete: boolean
  canFavorite: boolean
  canDuplicate: boolean
  canLeave: boolean
}

export interface SettingsPanelProps {
  defaultTab?: TabType
  onClose?: () => void
}
