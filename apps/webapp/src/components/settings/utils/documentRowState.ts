import {
  type DocumentGrantRole,
  formatAccessRoleLabel,
  resolveGeneralAccess
} from '@utils/isDocumentOwner'

import type { OwnedDocument } from '../types'

const nonEmpty = (value?: string | null): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** An old server omits `isOwner` and returns owned rows only, so undefined counts as owned. */
export const isOwnedDocumentRow = (doc: Pick<OwnedDocument, 'isOwner'>): boolean =>
  doc.isOwner !== false

/** Non-owned row where the caller holds an explicit grant (`myRole`). */
export const isSharedDocumentRow = (doc: Pick<OwnedDocument, 'isOwner' | 'myRole'>): boolean =>
  !isOwnedDocumentRow(doc) && Boolean(doc.myRole)

export const isInviteOnlyDocument = (
  doc: Pick<OwnedDocument, 'isPrivate' | 'generalAccess'>
): boolean => resolveGeneralAccess(doc) === 'invite'

export const resolveDocumentOwnerName = (
  doc: Pick<OwnedDocument, 'owner' | 'ownerDisplay'>
): string | null =>
  nonEmpty(doc.ownerDisplay?.display_name) ??
  nonEmpty(doc.ownerDisplay?.full_name) ??
  nonEmpty(doc.ownerDisplay?.username) ??
  nonEmpty(doc.owner?.display_name)

export const formatSharedRoleLabel = (role?: DocumentGrantRole | null): string | null =>
  role ? formatAccessRoleLabel(role) : null
