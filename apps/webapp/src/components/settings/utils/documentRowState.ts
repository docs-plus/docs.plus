import {
  canRoleDuplicateDocument,
  type DocumentEffectiveRole,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  formatAccessRoleLabel,
  formatGeneralAccessShortLabel,
  resolveGeneralAccess
} from '@utils/documentAccessPolicy'

import type { DocumentsScope } from '../constants'
import type {
  DocumentRowAccessBadge,
  DocumentRowProjection,
  DocumentRowSource,
  OwnedDocument
} from '../types'
import { documentDisplayName } from './documentDisplayName'

const nonEmpty = (value?: string | null): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** An old server omits `isOwner` and returns owned rows only, so undefined counts as owned. */
export const isOwnedDocumentRow = (doc: Pick<OwnedDocument, 'isOwner'>): boolean =>
  doc.isOwner !== false

const resolveDocumentOwnerName = (
  doc: Pick<OwnedDocument, 'owner' | 'ownerDisplay'>
): string | null =>
  nonEmpty(doc.ownerDisplay?.display_name) ??
  nonEmpty(doc.ownerDisplay?.full_name) ??
  nonEmpty(doc.ownerDisplay?.username) ??
  nonEmpty(doc.owner?.display_name)

const formatSharedRoleLabel = (role?: DocumentGrantRole | null): string | null =>
  role ? formatAccessRoleLabel(role) : null

function resolveAccessBadge(
  generalAccess: DocumentGeneralAccess,
  isShared: boolean
): DocumentRowAccessBadge {
  if (generalAccess === 'invite') {
    return { kind: 'invite', label: formatGeneralAccessShortLabel('invite') }
  }
  if (isShared) return null
  if (generalAccess === 'comment') {
    return { kind: 'comment', label: formatGeneralAccessShortLabel('comment') }
  }
  if (generalAccess === 'view') {
    return { kind: 'view', label: formatGeneralAccessShortLabel('view') }
  }
  return null
}

/** Single pure row projection shared by Settings list/grid/menu, Home rows, and CommandJump. */
export function projectDocumentRow(
  doc: DocumentRowSource,
  options?: { scope?: DocumentsScope; isOwnerOverride?: boolean }
): DocumentRowProjection {
  const isOwner = options?.isOwnerOverride ?? isOwnedDocumentRow(doc)
  const isShared = !isOwner && (Boolean(doc.myRole) || options?.scope === 'shared')
  const generalAccess = resolveGeneralAccess(doc)
  const isInviteOnly = generalAccess === 'invite'
  const hasRowAccess = isOwner || Boolean(doc.myRole) || !isInviteOnly
  const effectiveRole: DocumentEffectiveRole | 'none' = isOwner
    ? 'owner'
    : !hasRowAccess
      ? 'none'
      : doc.myRole === 'full'
        ? 'full'
        : doc.myRole === 'edit' || generalAccess === 'edit'
          ? 'edit'
          : doc.myRole === 'comment' || generalAccess === 'comment'
            ? 'comment'
            : 'view'
  const canDuplicate = canRoleDuplicateDocument({
    role: effectiveRole,
    isInviteOnly,
    allowVisitorCopy: doc.allowVisitorCopy,
    disableViewerExport: doc.disableViewerExport
  })

  return {
    displayName: documentDisplayName(doc),
    isOwner,
    isShared,
    generalAccess,
    isInviteOnly,
    accessBadge: resolveAccessBadge(generalAccess, isShared),
    roleLabel: isShared ? formatSharedRoleLabel(doc.myRole) : null,
    ownerName: isOwner ? null : resolveDocumentOwnerName(doc),
    isFavorite: Boolean(doc.isFavorite),
    canRename: isOwner,
    canDelete: isOwner,
    canFavorite: isOwner || isShared,
    canDuplicate,
    canLeave: isShared
  }
}
