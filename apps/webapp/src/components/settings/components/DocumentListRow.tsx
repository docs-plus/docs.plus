import TextInput from '@components/ui/TextInput'
import { useEffect, useRef, useState } from 'react'
import { LuFileText } from 'react-icons/lu'

import type { DocumentsListScope } from '../documentsQueryKey'
import useCommitDocumentRename from '../hooks/useCommitDocumentRename'
import { useDocumentLink } from '../hooks/useDocumentLink'
import { type DocumentMembersEntry } from '../hooks/useDocumentMembers'
import { openRenameDocumentDialog } from '../openRenameDocumentDialog'
import type { OwnedDocument } from '../types'
import { documentDisplayName } from '../utils/documentDisplayName'
import { documentListDate } from '../utils/documentListDate'
import { isOwnedDocumentRow, resolveDocumentOwnerName } from '../utils/documentRowState'
import DocumentMembersCluster from './DocumentMembersCluster'
import DocumentRowLabel from './DocumentRowLabel'
import DocumentRowMenu from './DocumentRowMenu'

interface DocumentListRowProps {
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
  /** True opens `RenameDocumentDialog` instead of the inline input. Read at rename time. */
  renameInDialog?: () => boolean
}

/**
 * The row is a link, so middle-click and Cmd/Ctrl-click open a new tab. The ⋮ menu is a sibling
 * (its trigger stops propagation). F2/Rename inlines an input: Enter/blur commit, Esc reverts.
 */
function DocumentListRow({
  doc,
  scope,
  members,
  unread,
  onOpenDocument,
  index,
  isActive,
  onActivate,
  onDelete,
  renameInDialog
}: DocumentListRowProps) {
  const totalUnread = (unread?.direct ?? 0) + (unread?.passive ?? 0)
  const label = documentDisplayName(doc)
  const date = documentListDate(doc, scope.sortKey)
  // Non-owned rows show the owner's name and hide Visitor rosters.
  const isOwner = isOwnedDocumentRow(doc)
  const ownerName = isOwner ? null : resolveDocumentOwnerName(doc)

  const { commit } = useCommitDocumentRename(scope)
  const [isRenaming, setIsRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const linkRef = useRef<HTMLAnchorElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // Enter commits then blurs the unmounting input, which would commit again — latch once.
  const finishedRef = useRef(false)
  const wasRenamingRef = useRef(false)

  const enterRename = () => {
    if (renameInDialog?.()) {
      openRenameDocumentDialog(doc, scope)
      return
    }
    setDraft(doc.title ?? '')
    finishedRef.current = false
    setIsRenaming(true)
  }

  // Focus + select after the popover has returned focus to its (now-unmounted) trigger.
  useEffect(() => {
    if (!isRenaming) return
    const timer = setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 40)
    return () => clearTimeout(timer)
  }, [isRenaming])

  // Return focus to the row link once the input is gone.
  useEffect(() => {
    if (isRenaming) {
      wasRenamingRef.current = true
      return
    }
    if (wasRenamingRef.current) {
      wasRenamingRef.current = false
      // Defer to the next frame so the committing Enter keystroke fully settles before
      // focus lands on the link — otherwise that same Enter activates it (navigates).
      requestAnimationFrame(() => linkRef.current?.focus())
    }
  }, [isRenaming])

  const { href, onClick: open } = useDocumentLink(doc.slug, onOpenDocument)

  const commitAndExit = () => {
    if (finishedRef.current) return
    finishedRef.current = true
    void commit(doc.documentId, doc.title, draft)
    setIsRenaming(false)
  }

  const cancelAndExit = () => {
    if (finishedRef.current) return
    finishedRef.current = true
    setIsRenaming(false)
  }

  if (isRenaming) {
    return (
      <li data-doc-row className="flex items-center gap-3 px-2 py-2">
        <LuFileText size={18} className="text-base-content/60 shrink-0" />
        <TextInput
          ref={inputRef}
          size="sm"
          wrapperClassName="min-w-0 flex-1"
          value={draft}
          maxLength={255}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Stop the key here: without it the committing Enter bubbles/defaults into the
            // row link (focused on exit) and navigates into the doc, leaving the modal.
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              commitAndExit()
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              cancelAndExit()
            }
          }}
          onBlur={commitAndExit}
          aria-label={`Rename “${label}”`}
        />
      </li>
    )
  }

  return (
    // The fill sits on an inner row: rounding the `li` would bend the sibling hairline.
    <li data-doc-row>
      {/* The link's `after:` box covers the whole row; sibling buttons sit above it. */}
      <div className="hover:bg-base-200 md:rounded-field relative flex items-center gap-1 pr-1 transition-colors [&>button]:relative">
        <a
          ref={linkRef}
          href={href}
          data-doc-row-link
          tabIndex={isActive ? 0 : -1}
          onClick={open}
          onFocus={() => onActivate(index)}
          onKeyDown={(e) => {
            if (e.key === 'F2' && isOwner) {
              e.preventDefault()
              enterRename()
            }
          }}
          className="rounded-field focus-visible:ring-primary flex min-w-0 flex-1 items-center gap-3 px-2 py-3 text-left transition-colors after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none">
          <LuFileText size={18} className="text-base-content/60 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              {totalUnread > 0 && (
                <span className="bg-primary size-2 shrink-0 rounded-full" aria-hidden="true" />
              )}
              <DocumentRowLabel doc={doc} className="min-w-0 text-sm" />
              {totalUnread > 0 && <span className="sr-only">{`, ${totalUnread} unread`}</span>}
            </span>
            {ownerName ? (
              <span className="text-meta text-base-content/60 truncate">
                <bdi>{ownerName}</bdi>
                <span className="sm:hidden"> · {date}</span>
              </span>
            ) : (
              <span className="text-meta text-base-content/60 sm:hidden">{date}</span>
            )}
          </span>
        </a>

        {isOwner && (
          <DocumentMembersCluster
            documentId={doc.documentId}
            memberCount={members?.member_count ?? 0}
            previews={members?.previews ?? []}
            tabIndex={-1}
          />
        )}
        <span className="text-meta text-base-content/60 hidden shrink-0 sm:block">{date}</span>

        <DocumentRowMenu
          doc={doc}
          scope={scope}
          isOwner={isOwner}
          triggerTabIndex={isActive ? 0 : -1}
          onRename={enterRename}
          onDelete={(keyboard) => onDelete(doc.documentId, keyboard)}
        />
      </div>
    </li>
  )
}

export default DocumentListRow
