import * as toast from '@components/toast'
import { outlineOf } from '@components/toc/utils/outline'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { ScrollArea } from '@components/ui/ScrollArea'
import TextInput from '@components/ui/TextInput'
import { Tooltip } from '@components/ui/Tooltip'
import { getComposerDraftPreview, subscribeComposerDrafts } from '@db/messageComposerDB'
import { Icons } from '@icons'
import { headingChat } from '@services/headingChat'
import { type ChatWindow, selectDocumentId, useChatStore, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { twMerge } from '@utils/twMerge'
import { resolveHeadingUnreadCount } from '@utils/unreadDisplay'
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'

import {
  buildHubSectionOptions,
  filterHubSectionOptions,
  type HubSectionOption,
  resolveFloatingHeadingTitle,
  stepHubOptionIndex
} from './utils/floatingHubModel'
import { useEditorHeadingRevision } from './utils/useEditorHeadingRevision'

const CLOSE_ALL_UNDO_MS = 5200

type Props = {
  overflowRooms: readonly ChatWindow[]
  allRooms: readonly ChatWindow[]
  showOverflow: boolean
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
    <li className="group/hubrow rounded-field hover:bg-base-200 flex items-center gap-1.5 px-2.5 py-2 transition-colors">
      <button
        type="button"
        onClick={onOpen}
        className="focus-visible:ring-primary rounded-field flex min-w-0 flex-1 items-start gap-2.5 text-left focus-visible:ring-2 focus-visible:outline-none">
        <Icons.chatroom
          size={16}
          aria-hidden
          className="text-base-content/60 mt-0.5 shrink-0 stroke-[1.75]"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="text-base-content truncate text-sm leading-5 font-medium">
              {title}
            </span>
            {unread > 0 && (
              <span className="bg-base-content/[0.11] text-base-content ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-semibold tabular-nums">
                {formatCappedCount(unread)}
              </span>
            )}
          </span>
          {draft && (
            <span className="text-meta block truncate text-[var(--primary-ink)]">
              Draft: {draft}
            </span>
          )}
        </span>
      </button>
      <Button
        variant="ghost"
        shape="square"
        size="xs"
        startIcon={Icons.close}
        iconSize={14}
        aria-label={`Close ${title}`}
        onClick={onClose}
        className="text-base-content/60 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary rounded-field size-7 min-h-7 min-w-7 shrink-0 border-0 p-0 focus-visible:ring-2 focus-visible:outline-none [&_svg]:stroke-[1.75]"
      />
    </li>
  )
}

const SectionOptionRow = ({
  option,
  optionId,
  highlighted,
  onHover,
  onSelect
}: {
  option: HubSectionOption
  optionId: string
  highlighted: boolean
  onHover: () => void
  onSelect: () => void
}) => {
  const unread = useChatStore((s) => resolveHeadingUnreadCount(option.id, s))
  const Icon = option.isDocumentChat ? Icons.messagesSquare : Icons.chatroom

  return (
    <button
      id={optionId}
      type="button"
      role="option"
      aria-selected={option.windowState === 'open'}
      tabIndex={-1}
      onMouseEnter={onHover}
      onClick={onSelect}
      className={twMerge(
        'hover:bg-base-200 focus-visible:ring-primary rounded-field text-base-content flex w-full cursor-pointer items-start gap-2.5 px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none',
        highlighted && 'bg-base-200'
      )}>
      <Icon
        size={16}
        aria-hidden
        className={twMerge(
          'mt-0.5 shrink-0 stroke-[1.75]',
          option.windowState === 'open' ? 'text-[var(--primary-ink)]' : 'text-base-content/60'
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-2 text-sm leading-5 font-medium break-words">
          {option.title}
        </span>
        {option.isDocumentChat && (
          <span className="text-meta text-base-content/60 font-normal">Document chat</span>
        )}
      </span>
      <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
        {unread > 0 && (
          <span className="bg-base-content/[0.11] text-base-content inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs leading-none font-semibold tabular-nums">
            {formatCappedCount(unread)}
          </span>
        )}
        {option.windowState === 'open' && (
          <span className="bg-primary/10 rounded-field px-1.5 py-0.5 text-xs leading-4 font-semibold text-[var(--primary-ink)]">
            Open
          </span>
        )}
        {option.windowState === 'shaded' && (
          <span className="text-base-content/60 text-xs leading-4 font-medium">Collapsed</span>
        )}
      </span>
    </button>
  )
}

export const FloatingChatsHub = ({ overflowRooms, allRooms, showOverflow }: Props) => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listboxRef = useRef<HTMLDivElement>(null)
  const baseId = useId()
  const listboxId = `${baseId}-sections`

  const workspaceId = useStore(selectDocumentId) ?? ''
  const docTitle = useStore((s) => s.settings.metadata?.title?.trim() || 'Document chat')
  const editor = useStore((s) => s.settings.editor.instance)
  const headingRevision = useEditorHeadingRevision(open ? editor : null)

  const resolveTitle = (win: ChatWindow) =>
    resolveFloatingHeadingTitle({
      editor,
      headingId: win.headingId,
      fallbackPath: win.headingPath,
      workspaceId,
      docTitle
    })

  const sectionOptions = useMemo<HubSectionOption[]>(() => {
    if (!open) return []
    void headingRevision
    const headings = editor && !editor.isDestroyed ? outlineOf(editor.state.doc) : []
    const allOptions = buildHubSectionOptions({ workspaceId, docTitle, headings, allRooms })
    return filterHubSectionOptions(allOptions, query)
  }, [allRooms, docTitle, editor, headingRevision, open, query, workspaceId])

  const clampedIndex =
    sectionOptions.length > 0 ? Math.min(highlightedIndex, sectionOptions.length - 1) : -1

  useEffect(() => {
    if (!open || clampedIndex < 0) return
    const activeEl = listboxRef.current?.querySelector<HTMLElement>(
      `#${CSS.escape(`${baseId}-opt-${clampedIndex}`)}`
    )
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [baseId, clampedIndex, open])

  useEffect(() => {
    if (!open) return
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [open])

  const handleOpenSection = (option: HubSectionOption) => {
    if (!workspaceId) return
    headingChat.openFloating(option.id)
    setOpen(false)
    setQuery('')
    setHighlightedIndex(0)
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (sectionOptions.length === 0) return

    if (event.key === 'Enter') {
      if (clampedIndex >= 0 && sectionOptions[clampedIndex]) {
        event.preventDefault()
        handleOpenSection(sectionOptions[clampedIndex])
      }
      return
    }

    const nextIndex = stepHubOptionIndex(clampedIndex, event.key, sectionOptions.length)
    if (nextIndex !== null) {
      event.preventDefault()
      setHighlightedIndex(nextIndex)
    }
  }

  const handleCollapseAll = () => {
    headingChat.collapseAllFloating()
    setOpen(false)
  }

  const handleCloseAll = () => {
    const result = headingChat.closeAllFloatingWithUndo()
    setOpen(false)
    if (!result) return

    toast.Info(`Closed ${result.count} chat${result.count === 1 ? '' : 's'}`, {
      id: 'floating-close-all-undo',
      duration: CLOSE_ALL_UNDO_MS,
      actionLabel: 'Undo',
      onAction: result.undo
    })
  }

  const triggerLabel = showOverflow
    ? `Open chats hub (${overflowRooms.length} collapsed)`
    : open
      ? 'Close section chats'
      : 'Open section chat'

  return (
    <Popover
      placement="top-end"
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setQuery('')
          setHighlightedIndex(0)
        }
      }}>
      {/* Controlled `open` disables Popover's own `useClick`, so the trigger owns its toggle. */}
      <Tooltip title={triggerLabel} placement="top" open={open ? false : undefined}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="floating-chats-hub"
            aria-label={triggerLabel}
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className={twMerge(
              'border-base-300 bg-base-100 hover:bg-base-200 hover:border-base-content/20 text-base-content/70 hover:text-base-content focus-visible:ring-primary rounded-t-box pointer-events-auto relative z-[46] flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 border border-b-0 shadow-[var(--shadow-tooltip)] transition-colors focus-visible:ring-2 focus-visible:outline-none pointer-coarse:h-11',
              open &&
                'border-primary/40 bg-primary/10 hover:bg-primary/15 hover:border-primary/50 text-[var(--primary-ink)] hover:text-[var(--primary-ink)]',
              showOverflow
                ? 'text-meta w-[60px] px-2 font-semibold tabular-nums pointer-coarse:w-[68px]'
                : 'w-10 pointer-coarse:w-11'
            )}>
            {showOverflow ? (
              <>
                <Icons.chatroom size={16} aria-hidden className="shrink-0 stroke-[1.75]" />
                <span>+{overflowRooms.length}</span>
              </>
            ) : (
              <Icons.plus
                size={18}
                aria-hidden
                className={twMerge(
                  'shrink-0 stroke-[1.75] motion-safe:transition-transform motion-safe:duration-150',
                  open && 'rotate-45'
                )}
              />
            )}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        aria-label="Chats hub"
        className={twMerge(
          popoverPanelClassName,
          'z-50 flex w-[340px] max-w-[calc(100vw-1rem)] flex-col p-0'
        )}>
        {overflowRooms.length > 0 && (
          <div className="border-base-300 border-b p-1.5">
            <p className="text-meta text-base-content/60 px-2.5 pt-1 pb-1 font-semibold">
              Collapsed chats
            </p>
            <ScrollArea scrollbarSize="thin" preserveWidth={false} className="max-h-44">
              <ul>
                {overflowRooms.map((win) => (
                  <ParkedRoomRow
                    key={win.id}
                    win={win}
                    workspaceId={workspaceId}
                    title={resolveTitle(win)}
                    onOpen={() => {
                      headingChat.shadeFloating(win.id, false)
                      setOpen(false)
                    }}
                    onClose={() => headingChat.closeFloating(win.id)}
                  />
                ))}
              </ul>
            </ScrollArea>
          </div>
        )}

        <div className="border-base-300 shrink-0 border-b p-2">
          <TextInput
            ref={searchInputRef}
            ghost
            size="sm"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={clampedIndex >= 0 ? `${baseId}-opt-${clampedIndex}` : undefined}
            aria-label="Filter sections to open chat"
            placeholder="Open section chat…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setHighlightedIndex(0)
            }}
            onKeyDown={handleSearchKeyDown}
            autoComplete="off"
            startIcon={
              <Icons.search size={16} className="text-base-content/60 shrink-0" aria-hidden />
            }
            endIcon={
              query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery('')
                    setHighlightedIndex(0)
                    searchInputRef.current?.focus()
                  }}
                  className="text-base-content/60 hover:text-base-content rounded-field inline-flex size-5 items-center justify-center">
                  <Icons.close size={14} aria-hidden />
                </button>
              ) : undefined
            }
          />
        </div>

        <ScrollArea scrollbarSize="thin" preserveWidth={false} className="max-h-72">
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="Section chats"
            className="flex flex-col gap-0.5 p-1.5">
            {sectionOptions.length === 0 ? (
              <div className="text-base-content/60 px-2.5 py-3 text-sm">No matching sections.</div>
            ) : (
              sectionOptions.map((option, index) => (
                <SectionOptionRow
                  key={option.id}
                  option={option}
                  optionId={`${baseId}-opt-${index}`}
                  highlighted={index === clampedIndex}
                  onHover={() => setHighlightedIndex(index)}
                  onSelect={() => handleOpenSection(option)}
                />
              ))
            )}
          </div>
        </ScrollArea>

        {allRooms.length >= 2 && (
          <div className="border-base-300 flex items-center justify-between gap-2 border-t px-2.5 py-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCollapseAll}
              className="text-meta text-base-content/70 hover:text-base-content rounded-field font-semibold">
              Collapse all
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCloseAll}
              className={twMerge('text-meta rounded-field font-semibold', dangerGhostClassName)}>
              Close all
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
