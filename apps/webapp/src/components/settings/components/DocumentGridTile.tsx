import { Icons } from '@icons'

import type { DocumentsListScope } from '../documentsQueryKey'
import { useDocumentLink } from '../hooks/useDocumentLink'
import { type DocumentMembersEntry } from '../hooks/useDocumentMembers'
import { openRenameDocumentDialog } from '../openRenameDocumentDialog'
import type { OwnedDocument } from '../types'
import { documentListDate } from '../utils/documentListDate'
import { projectDocumentRow } from '../utils/documentRowState'
import DocumentMembersCluster from './DocumentMembersCluster'
import DocumentPreviewPaper from './DocumentPreviewPaper'
import { DocumentRowAccessIcon } from './DocumentRowLabel'
import DocumentRowMenu from './DocumentRowMenu'

interface DocumentGridTileProps {
  doc: OwnedDocument
  scope: DocumentsListScope
  members?: DocumentMembersEntry
  /** Per-workspace unread counts for painting a calm unread dot. */
  unread?: { direct: number; passive: number }
  onOpenDocument?: () => void
  index: number
  isActive: boolean
  onActivate: (index: number) => void
  onDelete: (documentId: string, keyboard: boolean) => void
}

/** The whole tile is one link (middle-click opens a new tab); the footer buttons are siblings. */
function DocumentGridTile({
  doc,
  scope,
  members,
  unread,
  onOpenDocument,
  index,
  isActive,
  onActivate,
  onDelete
}: DocumentGridTileProps) {
  const totalUnread = (unread?.direct ?? 0) + (unread?.passive ?? 0)
  const date = documentListDate(doc, scope.sortKey)
  const row = projectDocumentRow(doc, { scope: scope.scope })

  const { href, onClick: open } = useDocumentLink(doc.slug, onOpenDocument)

  const openRenameDialog = () => openRenameDocumentDialog(doc, scope)

  return (
    <div className="rounded-box border-base-300 bg-base-100 hover:bg-base-200 focus-within:ring-primary relative flex flex-col border transition-colors focus-within:ring-2">
      <a
        href={href}
        data-doc-row-link
        tabIndex={isActive ? 0 : -1}
        onClick={open}
        onFocus={() => onActivate(index)}
        onKeyDown={(e) => {
          if (e.key === 'F2' && row.canRename) {
            e.preventDefault()
            openRenameDialog()
          }
        }}
        className="flex flex-col text-left after:absolute after:inset-0 focus-visible:outline-none">
        <span className="rounded-t-box relative flex aspect-[4/3] items-end justify-center overflow-hidden bg-[var(--pad-well)] px-3.5 pt-2.5">
          <DocumentPreviewPaper preview={doc.preview} title={doc.title} />
          {row.isFavorite && (
            <span className="absolute top-2 left-2 z-10">
              <Icons.star size={14} className="text-accent fill-accent" aria-label="Favorite" />
            </span>
          )}
          {row.accessBadge && (
            <span className="text-base-content/60 absolute top-2 right-2 z-10 flex items-center gap-1">
              <DocumentRowAccessIcon badge={row.accessBadge} size={14} className="" />
            </span>
          )}
        </span>
        <span className="text-base-content flex items-center gap-1.5 px-3 pt-3 text-sm font-medium">
          {totalUnread > 0 && (
            <span className="bg-primary size-2 shrink-0 rounded-full" aria-hidden="true" />
          )}
          <span className="line-clamp-2 min-w-0">{row.displayName}</span>
          {totalUnread > 0 && <span className="sr-only">{`, ${totalUnread} unread`}</span>}
        </span>
        <span className="text-meta text-base-content/60 truncate px-3 pt-0.5">
          {row.ownerName ? (
            <>
              <bdi>{row.ownerName}</bdi> · {date}
            </>
          ) : (
            date
          )}
        </span>
      </a>

      {/* The link's `after:` box covers the whole tile; footer buttons sit above it. */}
      <div className="mt-auto flex items-center gap-2 px-3 pt-1 pb-2 [&_button]:relative">
        {row.isOwner ? (
          <DocumentMembersCluster
            documentId={doc.documentId}
            memberCount={members?.member_count ?? 0}
            previews={members?.previews ?? []}
            size="xs"
            tabIndex={-1}
          />
        ) : (
          row.roleLabel && (
            <span className="badge badge-sm badge-soft shrink-0">{row.roleLabel}</span>
          )
        )}
        <div className="ml-auto">
          <DocumentRowMenu
            doc={doc}
            scope={scope}
            isOwner={row.isOwner}
            triggerTabIndex={isActive ? 0 : -1}
            onRename={openRenameDialog}
            onDelete={(keyboard) => onDelete(doc.documentId, keyboard)}
          />
        </div>
      </div>
    </div>
  )
}

export default DocumentGridTile
