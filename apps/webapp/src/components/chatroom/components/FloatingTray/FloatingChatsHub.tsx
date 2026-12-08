import { resolveHeadingBreadcrumbs } from '@components/chatroom/utils/buildHeadingPath'
import { headingLabel } from '@components/TipTap/placeholders'
import * as toast from '@components/toast'
import { outlineOf } from '@components/toc/utils/outline'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { getComposerDraftPreview, subscribeComposerDrafts } from '@db/messageComposerDB'
import { Icons } from '@icons'
import {
  type ChatWindow,
  selectDocumentId,
  useChatStore,
  useFloatingWindowsStore,
  useStore
} from '@stores'
import { twMerge } from '@utils/twMerge'
import { resolveHeadingUnreadCount } from '@utils/unreadDisplay'
import { useMemo, useState, useSyncExternalStore } from 'react'

const CLOSE_ALL_UNDO_MS = 5200

type Props = {
  overflowRooms: readonly ChatWindow[]
  allRooms: readonly ChatWindow[]
  showOverflow: boolean
  editorWidth: number
}

const ParkedRoomRow = ({
  win,
  workspaceId,
  title,
  onOpen,
  onClose
}: {
  win: ChatWindow
  workspaceId: string
  title: string
  onOpen: () => void
  onClose: () => void
}) => {
  const unread = useChatStore((s) => resolveHeadingUnreadCount(win.headingId, s))
  const draft = useSyncExternalStore(
    subscribeComposerDrafts,
    () => getComposerDraftPreview(workspaceId, win.channelId || win.headingId),
    () => null
  )

  return (
    <li className="group/hubrow rounded-field hover:bg-base-200 flex items-center gap-1.5 px-2 py-1.5">
      <button
        type="button"
        onClick={onOpen}
        className="focus-visible:ring-primary rounded-field min-w-0 flex-1 text-left focus-visible:ring-2 focus-visible:outline-none">
        <span className="flex items-center gap-1.5">
          <span className="text-base-content truncate text-sm font-medium">{title}</span>
          {unread > 0 && (
            <span className="bg-base-content/[0.11] text-base-content ml-auto inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums">
              {unread}
            </span>
          )}
        </span>
        {draft && (
          <span className="block truncate text-xs text-[var(--primary-ink)]">Draft: {draft}</span>
        )}
      </button>
      <Button
        variant="ghost"
        shape="square"
        size="xs"
        startIcon={Icons.close}
        iconSize={13}
        aria-label={`Close ${title}`}
        onClick={onClose}
        className="text-base-content/60 hover:text-base-content hover:bg-base-300 rounded-field size-7 min-h-7 min-w-7 shrink-0 p-0"
      />
    </li>
  )
}

export const FloatingChatsHub = ({ overflowRooms, allRooms, showOverflow, editorWidth }: Props) => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const workspaceId = useStore(selectDocumentId) ?? ''
  const docTitle = useStore((s) => s.settings.metadata?.title?.trim() || 'Document chat')
  const editor = useStore((s) => s.settings.editor.instance)

  const resolveTitle = (win: ChatWindow) => {
    if (win.headingId === workspaceId) return docTitle
    if (editor && !editor.isDestroyed) {
      const live = resolveHeadingBreadcrumbs(editor, win.headingId)?.at(-1)?.text?.trim()
      if (live) return live
    }
    return win.headingPath.at(-1)?.text?.trim() || 'Section chat'
  }

  const sectionOptions = useMemo(() => {
    const out: Array<{ id: string; title: string }> = []
    if (workspaceId) out.push({ id: workspaceId, title: `${docTitle} — Document chat` })
    if (editor && !editor.isDestroyed) {
      for (const node of outlineOf(editor.state.doc)) {
        if (!node.id || node.id === workspaceId) continue
        out.push({ id: node.id, title: headingLabel({ text: node.text, level: node.level }) })
      }
    }
    const needle = query.trim().toLowerCase()
    if (!needle) return out
    return out.filter((item) => item.title.toLowerCase().includes(needle))
  }, [docTitle, editor, query, workspaceId])

  const handleOpenSection = (headingId: string, title: string) => {
    if (!workspaceId) return
    useFloatingWindowsStore.getState().openFloating({
      headingId,
      documentId: workspaceId,
      headingPath: headingId === workspaceId ? [] : [{ id: headingId, text: title }],
      editorWidth
    })
    setOpen(false)
    setQuery('')
  }

  const handleCollapseAll = () => {
    useFloatingWindowsStore.getState().collapseAllFloating()
    setOpen(false)
  }

  const handleCloseAll = () => {
    const snapshot = useFloatingWindowsStore.getState().closeAllFloating()
    setOpen(false)
    if (snapshot.length === 0) return

    toast.Info(`Closed ${snapshot.length} chat${snapshot.length === 1 ? '' : 's'}`, {
      id: 'floating-close-all-undo',
      duration: CLOSE_ALL_UNDO_MS,
      actionLabel: 'Undo',
      onAction: () => {
        useFloatingWindowsStore.getState().restoreFloatingSnapshot(snapshot, editorWidth)
      }
    })
  }

  return (
    <Popover
      placement="top-end"
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="floating-chats-hub"
          aria-label={
            showOverflow
              ? `Open chats hub (${overflowRooms.length} collapsed)`
              : 'Open section chat'
          }
          className={twMerge(
            'border-base-300 bg-base-100 hover:bg-base-200 text-base-content focus-visible:ring-primary rounded-t-box pointer-events-auto relative z-[46] flex h-10 shrink-0 items-center justify-center gap-1 border border-b-0 shadow-[var(--shadow-tooltip)] transition-colors focus-visible:ring-2 focus-visible:outline-none pointer-coarse:h-11',
            showOverflow
              ? 'w-[60px] px-2 text-xs font-semibold tabular-nums pointer-coarse:w-[68px]'
              : 'w-10 pointer-coarse:w-11'
          )}>
          {showOverflow ? (
            <>
              <Icons.chatroom size={14} aria-hidden className="text-base-content/70 shrink-0" />
              <span>+{overflowRooms.length}</span>
            </>
          ) : (
            <Icons.plus size={16} aria-hidden />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Chats hub"
        className={twMerge(
          popoverPanelClassName,
          'z-50 flex w-[304px] max-w-[calc(100vw-1rem)] flex-col p-0'
        )}>
        {overflowRooms.length > 0 && (
          <div className="border-base-300/60 border-b p-2">
            <p className="text-base-content/50 px-2 pb-1 text-[11px] font-semibold tracking-wide uppercase">
              Collapsed chats
            </p>
            <ul className="max-h-44 overflow-y-auto">
              {overflowRooms.map((win) => (
                <ParkedRoomRow
                  key={win.id}
                  win={win}
                  workspaceId={workspaceId}
                  title={resolveTitle(win)}
                  onOpen={() => {
                    useFloatingWindowsStore.getState().shadeFloating(win.id, false, editorWidth)
                    setOpen(false)
                  }}
                  onClose={() => useFloatingWindowsStore.getState().closeFloating(win.id)}
                />
              ))}
            </ul>
          </div>
        )}

        <div className="p-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Open section chat…"
            aria-label="Filter sections to open chat"
            className="input input-sm bg-base-200/70 border-base-300 rounded-field w-full text-xs"
          />
          <ul className="mt-1.5 max-h-44 overflow-y-auto">
            {sectionOptions.length === 0 ? (
              <li className="text-base-content/50 px-2 py-2 text-xs">No matching sections</li>
            ) : (
              sectionOptions.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => handleOpenSection(item.id, item.title)}
                    className="hover:bg-base-200 focus-visible:ring-primary rounded-field text-base-content flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs font-medium focus-visible:ring-2 focus-visible:outline-none">
                    <Icons.chatroom
                      size={13}
                      aria-hidden
                      className="text-base-content/50 shrink-0"
                    />
                    <span className="truncate">{item.title}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>

        {allRooms.length >= 2 && (
          <div className="border-base-300/60 flex items-center justify-between gap-2 border-t px-2.5 py-2">
            <Button
              variant="ghost"
              size="xs"
              onClick={handleCollapseAll}
              className="text-base-content/75 hover:text-base-content rounded-field text-xs">
              Collapse all
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={handleCloseAll}
              className="text-error hover:bg-error/10 rounded-field text-xs">
              Close all
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
