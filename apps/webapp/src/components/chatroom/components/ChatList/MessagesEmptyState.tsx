import { buildSectionPreview } from '@components/toc/utils/sectionPreviewClone'
import Button from '@components/ui/Button'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useLayoutEffect, useState } from 'react'

const EXCERPT_SYNC_THROTTLE_MS = 250

function readSectionExcerpt(headingId: string): string {
  if (typeof document === 'undefined') return ''
  try {
    const preview = buildSectionPreview(headingId)
    return preview.body?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  } catch {
    return ''
  }
}

/**
 * Virtuoso `EmptyPlaceholder` slot: shown only when the list has zero items.
 * Grounded empty channel card with a live DOM excerpt synced via `buildSectionPreview`.
 */
export const MessagesEmptyState = () => {
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const headingPath = useChatStore((state) => state.chatRoom.headingPath)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const workspaceId = useStore(selectDocumentId)
  const docTitle = useStore((state) => state.settings.metadata?.title ?? '')
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const editor = useStore((state) => state.settings.editor.instance)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))

  const isWorkspaceChat = Boolean(headingId && headingId === workspaceId)
  const isFullChat = !isMobile && effectiveLayout === 'full'
  const headingTitle = isWorkspaceChat
    ? docTitle || 'Document chat'
    : headingPath.length > 0
      ? (headingPath[headingPath.length - 1]?.text ?? '')
      : ''

  const [excerpt, setExcerpt] = useState('')

  useLayoutEffect(() => {
    if (!headingId || isWorkspaceChat || !editor || editor.isDestroyed) {
      setExcerpt('')
      return
    }

    const sync = () => {
      if (editor.isDestroyed) return
      setExcerpt(readSectionExcerpt(headingId))
    }

    sync()

    let timer: ReturnType<typeof setTimeout> | null = null
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged || timer !== null) return
      timer = setTimeout(() => {
        timer = null
        sync()
      }, EXCERPT_SYNC_THROTTLE_MS)
    }

    editor.on('transaction', onTransaction)
    return () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      editor.off('transaction', onTransaction)
    }
  }, [editor, headingId, isWorkspaceChat, providerSyncing])

  if (!headingId) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <p className="text-base-content/60 text-sm">No messages yet.</p>
      </div>
    )
  }

  return (
    <div className="flex h-full items-center justify-center px-6 py-8">
      <div className="mx-auto flex w-full max-w-[28rem] flex-col items-center gap-2 text-center">
        {isWorkspaceChat && docTitle && (
          <span className="text-base-content/60 text-xs font-medium tracking-wide uppercase">
            Document chat
          </span>
        )}
        {headingTitle && (
          <h3 className="text-base-content line-clamp-2 text-base font-semibold">{headingTitle}</h3>
        )}
        {excerpt && (
          <p className="text-base-content/70 line-clamp-2 max-w-[26rem] text-sm leading-relaxed">
            {excerpt}
          </p>
        )}
        <p className="text-base-content/60 text-sm">
          {!canComment
            ? 'No messages yet.'
            : isWorkspaceChat
              ? 'Start a document-wide conversation.'
              : 'Start the conversation for this section.'}
        </p>
        {isFullChat && !isWorkspaceChat && headingPath.length > 0 && (
          <Button
            variant="quiet"
            data-full-chat-only="true"
            className="mt-1"
            onClick={() =>
              headingChat.setLayout('reveal-document', {
                focusMain: 'always',
                afterReveal: () => arriveAtHeading(headingId)
              })
            }>
            View section in doc
          </Button>
        )}
      </div>
    </div>
  )
}
