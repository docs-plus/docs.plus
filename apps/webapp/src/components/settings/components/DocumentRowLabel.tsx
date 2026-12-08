import { getGeneralAccessIcon } from '@components/TipTap/pad-title-section/utils/shareConfig'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

import type { DocumentRowAccessBadge, DocumentRowSource } from '../types'
import { projectDocumentRow } from '../utils/documentRowState'

export function DocumentRowAccessIcon({
  badge,
  size = 13,
  className = 'text-base-content/60 shrink-0'
}: {
  badge: DocumentRowAccessBadge
  size?: number
  className?: string
}) {
  if (!badge) return null
  const Icon = getGeneralAccessIcon(badge.kind)
  return <Icon size={size} className={className} aria-label={badge.label} title={badge.label} />
}

interface DocumentRowLabelProps {
  doc: DocumentRowSource
  className?: string
}

/**
 * Title and badges shared by the Settings list row and the Home Documents row.
 */
function DocumentRowLabel({ doc, className }: DocumentRowLabelProps) {
  const row = projectDocumentRow(doc)

  return (
    <span className={twMerge('flex min-w-0 items-center gap-1.5', className)}>
      <span className="text-base-content truncate font-medium">{row.displayName}</span>
      {row.isFavorite && (
        <Icons.star size={13} className="text-accent fill-accent shrink-0" aria-label="Favorite" />
      )}
      <DocumentRowAccessIcon badge={row.accessBadge} size={13} />
      {row.roleLabel && <span className="badge badge-sm badge-soft shrink-0">{row.roleLabel}</span>}
    </span>
  )
}

export default DocumentRowLabel
