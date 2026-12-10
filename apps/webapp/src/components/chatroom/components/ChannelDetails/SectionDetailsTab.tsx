import { buildSectionPreview, type SectionPreview } from '@components/toc/utils/sectionPreviewClone'
import Button from '@components/ui/Button'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectPresenceOthers } from '@services/workspacePresenceSync'
import { selectDocumentId, useAuthStore, useChatWindowsStore, useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import { selectCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { formatDistanceToNow } from 'date-fns'
import throttle from 'lodash/throttle'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useOptionalChatroomContext } from '../../chatroomContextBase'
import { useHeadingBreadcrumbPath } from '../../hooks/useHeadingBreadcrumbPath'

const SECTION_PREVIEW_THROTTLE_MS = 250
const SECTION_PREVIEW_MAX_BLOCKS = 16

function formatLastEdited(value: string | Date | null | undefined): string {
  if (!value) return 'Recently'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return 'Recently'
  return formatDistanceToNow(date, { addSuffix: true })
}

export const SectionDetailsTab = () => {
  const chatroomCtx = useOptionalChatroomContext()
  const listRef = chatroomCtx?.listRef
  const dockedHeadingId = useChatWindowsStore((state) => state.docked?.headingId ?? '')
  const headingId = chatroomCtx?.headingId || dockedHeadingId
  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)
  const editor = useStore((state) => state.settings.editor.instance)
  const profileId = useAuthStore((state) => state.profile?.id ?? null)
  const callerUserId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const activeInDocCount = useStore((state) =>
    state.usersPresence ? selectPresenceOthers(state.usersPresence.values(), profileId).length : 0
  )

  const headingPath = useHeadingBreadcrumbPath()
  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const isRemovedSection = Boolean(
    headingId && !isWorkspaceChat && headingPath !== null && headingPath.length === 0
  )

  const [previewRevision, setPreviewRevision] = useState(0)
  const [preview, setPreview] = useState<SectionPreview | null>(null)
  const proseHostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isWorkspaceChat || !headingId || !editor || editor.isDestroyed) return

    const bump = throttle(() => setPreviewRevision((n) => n + 1), SECTION_PREVIEW_THROTTLE_MS, {
      leading: false,
      trailing: true
    })
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) bump()
    }
    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
      bump.cancel()
    }
  }, [editor, headingId, isWorkspaceChat])

  useLayoutEffect(() => {
    if (isWorkspaceChat || !headingId || isRemovedSection) {
      setPreview(null)
      return
    }
    setPreview(buildSectionPreview(headingId, { maxBlocks: SECTION_PREVIEW_MAX_BLOCKS }))
  }, [headingId, isRemovedSection, isWorkspaceChat, previewRevision])

  useLayoutEffect(() => {
    const host = proseHostRef.current
    if (!host) return
    host.replaceChildren()
    if (!preview) return
    if (preview.heading) host.appendChild(document.importNode(preview.heading, true))
    if (preview.body) host.appendChild(document.importNode(preview.body, true))
  }, [preview])

  const items = listRef?.current?.data.get() ?? []
  let messageCount = 0
  let latestMessageAt: string | null = null
  for (const item of items) {
    if (item.kind !== 'message') continue
    messageCount += 1
    if (item.row.created_at) latestMessageAt = item.row.created_at
  }
  const lastActivityAt = latestMessageAt ?? metadata?.createdAt ?? null

  const chatRoomUrl = useMemo(() => {
    if (!headingId) return ''
    return padUrl.link({ kind: 'chat', linkId: headingId })
  }, [headingId])

  const { copy } = useCopyToClipboard({
    successMessage: 'Channel link copied',
    errorMessage: 'Failed to copy URL'
  })

  const handleOpenInDoc = () => {
    if (!headingId || isRemovedSection) return
    headingChat.setLayout('reveal-document', {
      focusMain: 'always',
      afterReveal: () => {
        if (!isWorkspaceChat) arriveAtHeading(headingId)
      }
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scrollbar-custom min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {isWorkspaceChat ? (
          <div className="space-y-2">
            <h3 className="text-base-content text-sm leading-snug font-semibold">
              {metadata?.title?.trim() || 'Untitled document'}
            </h3>
            <p className="text-base-content/70 text-sm leading-relaxed">
              {metadata?.description?.trim() ||
                'Document-level channel for general notes and updates across every section.'}
            </p>
          </div>
        ) : isRemovedSection ? (
          <div className="text-base-content/70 space-y-1.5 text-sm leading-relaxed">
            <p className="text-base-content font-medium">Section removed from document</p>
            <p>
              This heading is no longer in the document, but its conversation history is preserved
              here.
            </p>
          </div>
        ) : (
          <div
            ref={proseHostRef}
            data-testid="channel-details-section-preview"
            className="text-base-content/85 [&_code]:bg-base-content/[0.08] space-y-2 text-sm leading-relaxed [&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_p]:text-sm [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:pl-4"
          />
        )}

        <dl className="border-base-300/60 divide-base-300/60 mt-5 divide-y border-t border-b text-xs">
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-base-content/60">Messages</dt>
            <dd className="text-base-content font-medium tabular-nums">{messageCount}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-base-content/60">Last edited</dt>
            <dd className="text-base-content font-medium">{formatLastEdited(lastActivityAt)}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <dt className="text-base-content/60">Active in doc</dt>
            <dd className="text-base-content font-medium tabular-nums">
              {activeInDocCount > 0 ? `${activeInDocCount} online` : 'Only you'}
            </dd>
          </div>
        </dl>
      </div>

      <div className="border-base-300/60 flex shrink-0 items-center gap-2 border-t px-4 py-3">
        <Button
          variant="ghost"
          size="sm"
          startIcon={editingLocked ? Icons.eye : Icons.edit}
          iconSize={14}
          disabled={isRemovedSection || !headingId}
          onClick={handleOpenInDoc}
          className="bg-primary/10 hover:bg-primary/15 rounded-field flex-1 justify-center font-medium text-[var(--primary-ink)] disabled:opacity-45">
          {editingLocked ? 'View in doc' : 'Edit in doc'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          startIcon={Icons.link}
          iconSize={14}
          disabled={!chatRoomUrl}
          onClick={() => {
            if (chatRoomUrl) copy(chatRoomUrl)
          }}
          className="bg-base-200 hover:bg-base-300 text-base-content/80 rounded-field shrink-0 font-medium">
          Copy link
        </Button>
      </div>
    </div>
  )
}
