import { resolveGeneralAccess } from '@utils/isDocumentOwner'
import { twMerge } from '@utils/twMerge'
import { LuEye, LuLock, LuStar } from 'react-icons/lu'

import type { OwnedDocument } from '../types'
import { documentDisplayName } from '../utils/documentDisplayName'
import { formatSharedRoleLabel, isSharedDocumentRow } from '../utils/documentRowState'

interface DocumentRowLabelProps {
  doc: Pick<
    OwnedDocument,
    | 'title'
    | 'slug'
    | 'isFavorite'
    | 'isPrivate'
    | 'readOnly'
    | 'generalAccess'
    | 'myRole'
    | 'isOwner'
  >
  className?: string
}

/**
 * Title and badges shared by the Settings list row and the Home Documents row.
 */
function DocumentRowLabel({ doc, className }: DocumentRowLabelProps) {
  const isShared = isSharedDocumentRow(doc)
  const generalAccess = resolveGeneralAccess(doc)
  const isInviteOnly = generalAccess === 'invite'
  const showReadOnlyIcon = !isShared && (generalAccess === 'comment' || generalAccess === 'view')
  const roleLabel = isShared ? formatSharedRoleLabel(doc.myRole) : null

  return (
    <span className={twMerge('flex min-w-0 items-center gap-1.5', className)}>
      <span className="text-base-content truncate font-medium">{documentDisplayName(doc)}</span>
      {doc.isFavorite && (
        <LuStar size={13} className="text-accent fill-accent shrink-0" aria-label="Favorite" />
      )}
      {isInviteOnly && (
        <LuLock
          size={13}
          className="text-base-content/60 shrink-0"
          aria-label="Invite only"
          title="Invite only"
        />
      )}
      {showReadOnlyIcon && (
        <LuEye size={13} className="text-base-content/60 shrink-0" aria-label="Read-only" />
      )}
      {roleLabel && <span className="badge badge-sm badge-soft shrink-0">{roleLabel}</span>}
    </span>
  )
}

export default DocumentRowLabel
