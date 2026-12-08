import Button from '@components/ui/Button'
import { getComposerDraftPreview, subscribeComposerDrafts } from '@db/messageComposerDB'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { headingChat } from '@services/headingChat'
import { type ChatWindow, selectDocumentId, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { useMemo, useSyncExternalStore } from 'react'

import { resolveFloatingHeadingTitle } from './utils/floatingHubModel'
import { useEditorHeadingRevision } from './utils/useEditorHeadingRevision'

type Props = {
  win: ChatWindow
}

/**
 * In-Place Shaded Header Bar (`200×40px` fine / `212×44px` coarse).
 * Strictly unmounts `<ChatroomProvider>` (0 Realtime topics, frozen read cursors).
 */
export const FloatingShadedBar = ({ win }: Props) => {
  const workspaceId = useStore(selectDocumentId) ?? ''
  const docTitle = useStore((s) => s.settings.metadata?.title?.trim() || 'Document chat')
  const editor = useStore((s) => s.settings.editor.instance)
  const headingRevision = useEditorHeadingRevision(editor)

  const title = useMemo(() => {
    void headingRevision
    return resolveFloatingHeadingTitle({
      editor,
      headingId: win.headingId,
      fallbackPath: win.headingPath,
      workspaceId,
      docTitle
    })
  }, [docTitle, editor, headingRevision, win.headingId, win.headingPath, workspaceId])

  const { unreadCount } = useChannelUnread({ headingId: win.headingId })
  const presentUsers = usePresentUsers(win.headingId)
  const draftPreview = useSyncExternalStore(
    subscribeComposerDrafts,
    () => getComposerDraftPreview(workspaceId, win.channelId || win.headingId),
    () => null
  )

  const handleOpen = () => {
    headingChat.shadeFloating(win.id, false)
  }

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation()
    headingChat.closeFloating(win.id)
  }

  return (
    <div
      data-chat-shaded-bar={win.id}
      data-chat-heading-id={win.headingId}
      className="group/shaded border-base-300 bg-base-100 hover:border-base-content/25 rounded-t-box pointer-events-auto relative z-[45] flex h-10 w-[200px] shrink-0 items-center gap-1 border border-b-0 pr-1.5 pl-3 shadow-[var(--shadow-tooltip)] transition-colors pointer-coarse:h-11 pointer-coarse:w-[212px]">
      <button
        type="button"
        onClick={handleOpen}
        aria-label={`Open ${title}`}
        className="focus-visible:ring-primary rounded-field flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left focus-visible:ring-2 focus-visible:outline-none">
        {presentUsers.length > 0 && (
          <span aria-hidden="true" className="bg-success size-1.5 shrink-0 rounded-full" />
        )}
        <span className="text-base-content truncate text-sm font-medium">{title}</span>
        {unreadCount > 0 ? (
          <span
            aria-hidden="true"
            className="bg-base-content/[0.11] text-base-content ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-semibold tabular-nums">
            {formatCappedCount(unreadCount)}
          </span>
        ) : draftPreview ? (
          <span
            aria-hidden="true"
            className="bg-primary/10 rounded-field ml-auto shrink-0 px-1.5 py-0.5 text-xs leading-none font-medium text-[var(--primary-ink)]">
            Draft
          </span>
        ) : null}
      </button>

      <Button
        variant="ghost"
        shape="square"
        size="xs"
        startIcon={Icons.close}
        iconSize={14}
        aria-label={`Close ${title}`}
        onClick={handleClose}
        className="text-base-content/60 hover:text-base-content hover:bg-base-200 rounded-field size-7 min-h-7 min-w-7 shrink-0 p-0 opacity-0 transition-opacity group-focus-within/shaded:opacity-100 group-hover/shaded:opacity-100 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 pointer-coarse:opacity-100 [&_svg]:stroke-[1.75]"
      />
    </div>
  )
}
