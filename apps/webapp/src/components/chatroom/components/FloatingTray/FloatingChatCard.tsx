import { ChatroomProvider } from '@components/chatroom/ChatroomContext'
import ChannelComposer from '@components/chatroom/components/ChannelComposer/ChannelComposer'
import MessageFeed from '@components/chatroom/components/MessageFeed/MessageFeed'
import { useHeadingBreadcrumbPath } from '@components/chatroom/hooks/useHeadingBreadcrumbPath'
import { useHeadingChannel } from '@components/chatroom/hooks/useHeadingChannel'
import { useSectionEditors } from '@components/chatroom/hooks/useSectionEditors'
import Button from '@components/ui/Button'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { useRovingToolbar } from '@hooks/useRovingToolbar'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import { padUrl } from '@services/padUrl'
import { type ChatWindow, selectDocumentId, useChatWindowsStore, useStore } from '@stores'
import { formatCappedCount } from '@utils/formatCappedCount'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { FLOAT_CARD_DEFAULT_WIDTH } from '@utils/solveFloatingTraySlots'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

type Props = {
  win: ChatWindow
  isFocused: boolean
}

const FloatMenuAction = ({
  icon,
  label,
  disabled,
  onSelect
}: {
  icon: ReactNode
  label: string
  disabled?: boolean
  onSelect: () => void
}) => {
  const { setIsOpen } = useContextMenuContext()
  return (
    <MenuItem
      disabled={disabled}
      onClick={() => {
        if (disabled) return
        setIsOpen(false)
        onSelect()
      }}>
      <ContextMenuRow icon={icon} disabled={disabled}>
        {label}
      </ContextMenuRow>
    </MenuItem>
  )
}

export const FloatingChatCard = ({ win, isFocused }: Props) => {
  const cardRef = useRef<HTMLDivElement>(null)
  const hoverPortalRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  const workspaceId = useStore(selectDocumentId) ?? ''
  const docTitle = useStore((s) => s.settings.metadata?.title?.trim() || 'Document chat')
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)

  const isWorkspaceChat = Boolean(win.headingId && workspaceId && win.headingId === workspaceId)
  const headingPath = useHeadingBreadcrumbPath(win.id)
  const isRemovedSection = !isWorkspaceChat && headingPath !== null && headingPath.length === 0
  const effectiveCrumbs = isWorkspaceChat ? null : (headingPath ?? win.headingPath)

  const leafTitle = isWorkspaceChat
    ? docTitle
    : isRemovedSection
      ? 'Removed section'
      : effectiveCrumbs?.at(-1)?.text?.trim() || 'Section chat'
  const parentTitle =
    !isWorkspaceChat && effectiveCrumbs && effectiveCrumbs.length > 1
      ? (effectiveCrumbs[effectiveCrumbs.length - 2]?.text?.trim() ?? '')
      : ''

  const resolveError = useHeadingChannel({
    windowId: win.id,
    headingId: win.headingId,
    channelId: win.channelId,
    documentId: win.documentId
  })
  const channelId = win.channelId
  const { unreadCount } = useChannelUnread({ headingId: win.headingId })
  const presentInChannel = usePresentUsers(win.headingId)
  const sectionEditors = useSectionEditors(win.headingId, !isWorkspaceChat)

  const subtitleText = useMemo(() => {
    const parts: string[] = []
    if (isWorkspaceChat) parts.push('Document chat')
    else if (parentTitle) parts.push(parentTitle)

    if (sectionEditors.length > 0) {
      const first = sectionEditors[0].name.trim().split(/\s+/)[0] || sectionEditors[0].name
      parts.push(`${first} editing doc`)
    } else if (presentInChannel.length > 0) {
      parts.push(`${presentInChannel.length} online`)
    }
    return parts.join(' · ')
  }, [isWorkspaceChat, parentTitle, presentInChannel.length, sectionEditors])

  const chatRoomUrl = useMemo(
    () => (win.headingId ? padUrl.link({ kind: 'chat', linkId: win.headingId }) : ''),
    [win.headingId]
  )
  const { copy } = useCopyToClipboard({
    successMessage: 'Channel link copied',
    errorMessage: 'Failed to copy URL'
  })

  const handleFocus = useCallback(() => {
    useChatWindowsStore.getState().focusFloating(win.id)
  }, [win.id])

  const handleShade = useCallback(() => {
    headingChat.shadeFloating(win.id, true)
  }, [win.id])

  const handleClose = useCallback(() => {
    headingChat.closeFloating(win.id)
  }, [win.id])

  const handleExpandFull = useCallback(() => {
    headingChat.expandFloatToFullChat(win.headingId)
  }, [win.headingId])

  const handleDock = useCallback(
    (side: 'right' | 'bottom') => {
      headingChat.open({
        kind: 'heading',
        headingId: win.headingId,
        layout: side,
        persistDock: true,
        focusComposer: true,
        syncUrl: 'replace'
      })
    },
    [win.headingId]
  )

  const handleJumpToSection = useCallback(() => {
    if (!isWorkspaceChat) arriveAtHeading(win.headingId)
  }, [isWorkspaceChat, win.headingId])

  // Escape Layer 6 (Floating card blur): capture phase runs before ProseMirror / @tiptap/suggestion
  // closes popovers or prevents default, and `full-chat-exit` yields to modals, menus, popovers,
  // passive previews, and active reply/edit/comment memory (cleared by `useHandleEscKey`).
  useEffect(() => {
    const el = cardRef.current
    if (!el) return

    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!padOverlays.canRun('full-chat-exit')) return

      event.preventDefault()
      event.stopPropagation()
      const active = document.activeElement
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur()
      }
      document.getElementById(PAD_MAIN_ID)?.focus({ preventScroll: true })
    }

    el.addEventListener('keydown', onKeyDownCapture, true)
    return () => el.removeEventListener('keydown', onKeyDownCapture, true)
  }, [])

  const {
    toolbarRef,
    onKeyDown: onToolbarKeyDown,
    onFocusCapture
  } = useRovingToolbar(`${win.id}:${menuOpen}`)

  return (
    <section
      ref={cardRef}
      data-chat-window-id={win.id}
      data-chat-heading-id={win.headingId}
      data-chat-surface="floating"
      data-chat-focused={isFocused ? 'true' : 'false'}
      aria-label={`Floating chat: ${leafTitle}`}
      onPointerDownCapture={handleFocus}
      onFocusCapture={handleFocus}
      style={{
        width: FLOAT_CARD_DEFAULT_WIDTH,
        height: 'clamp(min(300px, 100%), 58vh, 440px)'
      }}
      className={twMerge(
        'group/float group/chat rounded-t-box bg-base-100 @container/chat pointer-events-auto relative flex max-h-full max-w-[calc(100%-16px)] shrink-0 flex-col overflow-hidden border border-b-0 motion-safe:animate-[doc-content-in_160ms_ease-out_both] pointer-coarse:h-[clamp(min(312px,100%),58vh,440px)]',
        isFocused
          ? "border-base-content/20 [[data-theme='docsplus-dark-hc']_&]:border-primary z-[47] shadow-[var(--shadow-tooltip),var(--shadow-overlay)]"
          : 'border-base-300 z-[45] shadow-[var(--shadow-tooltip)]'
      )}>
      {/* 48px (52px coarse) 2-line floating header */}
      <header
        className={twMerge(
          'border-base-300 relative z-40 flex h-12 shrink-0 items-center justify-between gap-1.5 border-b-[length:var(--border,1px)] border-solid pr-2 pl-3 pointer-coarse:h-[52px]',
          isFocused ? 'bg-base-100' : 'bg-base-200/50'
        )}>
        <button
          type="button"
          onClick={handleShade}
          aria-label={`Collapse ${leafTitle}`}
          className="focus-visible:ring-primary rounded-field flex min-w-0 flex-1 flex-col justify-center py-1 text-left focus-visible:ring-2 focus-visible:outline-none">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="text-base-content truncate text-sm leading-tight font-semibold">
              {leafTitle}
            </span>
            {unreadCount > 0 && (
              <span
                aria-hidden="true"
                className="bg-base-content/[0.11] text-base-content inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-xs leading-none font-semibold tabular-nums">
                {formatCappedCount(unreadCount)}
              </span>
            )}
          </span>
          {subtitleText && (
            <span className="text-base-content/60 truncate text-xs leading-tight">
              {subtitleText}
            </span>
          )}
        </button>

        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Floating window controls"
          onKeyDown={onToolbarKeyDown}
          onFocusCapture={onFocusCapture}
          className={twMerge(
            'flex shrink-0 items-center gap-1 transition-opacity',
            !isFocused &&
              'opacity-75 group-focus-within/float:opacity-100 group-hover/float:opacity-100'
          )}>
          <DropdownMenu
            placement="bottom-end"
            onOpenChange={setMenuOpen}
            className="min-w-48"
            trigger={({ ref, getProps }) => (
              <Button
                ref={ref}
                variant="ghost"
                shape="square"
                size="xs"
                startIcon={Icons.moreVertical}
                iconSize={15}
                tooltip={menuOpen ? undefined : 'More actions'}
                {...getProps({
                  'aria-label': 'More actions',
                  'aria-expanded': menuOpen
                })}
                className="text-base-content/70 hover:text-base-content hover:bg-base-200 rounded-field size-7 min-h-7 min-w-7 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
              />
            )}>
            <FloatMenuAction
              icon={<Icons.maximize2 size={15} aria-hidden />}
              label="Open Full Chat"
              onSelect={handleExpandFull}
            />
            <FloatMenuAction
              icon={<Icons.panelRight size={15} aria-hidden />}
              label="Dock to side"
              disabled={!canDockRight}
              onSelect={() => handleDock('right')}
            />
            <FloatMenuAction
              icon={<Icons.panelBottom size={15} aria-hidden />}
              label="Dock to bottom"
              onSelect={() => handleDock('bottom')}
            />
            <ContextMenuDivider />
            <FloatMenuAction
              icon={<Icons.link size={15} aria-hidden />}
              label="Copy link"
              disabled={!chatRoomUrl}
              onSelect={() => {
                if (chatRoomUrl) copy(chatRoomUrl)
              }}
            />
            {!isWorkspaceChat && !isRemovedSection && (
              <FloatMenuAction
                icon={<Icons.fileText size={15} aria-hidden />}
                label="Jump to section"
                onSelect={handleJumpToSection}
              />
            )}
          </DropdownMenu>

          <div
            role="group"
            aria-label="Window actions"
            className="bg-base-200 rounded-field [[data-theme='docsplus-dark-hc']_&]:border-base-300 flex shrink-0 items-center pointer-coarse:gap-1 [[data-theme='docsplus-dark-hc']_&]:border">
            <Button
              variant="ghost"
              shape="square"
              size="xs"
              startIcon={Icons.minus}
              iconSize={14}
              aria-label={`Collapse ${leafTitle}`}
              tooltip="Collapse"
              data-testid="float-collapse-btn"
              onClick={handleShade}
              className="text-base-content/70 hover:text-base-content hover:bg-base-300 rounded-field size-7 min-h-7 min-w-7 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
            />
            <Button
              variant="ghost"
              shape="square"
              size="xs"
              startIcon={Icons.maximize2}
              iconSize={13}
              aria-label={`Expand ${leafTitle} to Full Chat`}
              tooltip="Full chat"
              data-testid="float-expand-btn"
              onClick={handleExpandFull}
              className="text-base-content/70 hover:text-base-content hover:bg-base-300 rounded-field size-7 min-h-7 min-w-7 p-0 pointer-coarse:hidden"
            />
            <Button
              variant="ghost"
              shape="square"
              size="xs"
              startIcon={Icons.close}
              iconSize={14}
              aria-label={`Close ${leafTitle}`}
              tooltip="Close"
              data-testid="float-close-btn"
              onClick={handleClose}
              className="text-base-content/70 hover:text-base-content hover:bg-base-300 rounded-field size-7 min-h-7 min-w-7 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
            />
          </div>
        </div>
      </header>

      {/* Mounted ChatroomProvider for this open floating window (unmounts strictly on shade/park).
          Keyed on `(id, headingId, String(channelId))` so `undefined` -> `null` -> `string` remounts
          identically to the docked chatroom (#402). */}
      <ChatroomProvider
        key={`${win.id}:${win.headingId}:${String(channelId)}`}
        windowId={win.id}
        headingId={win.headingId}
        channelId={channelId ?? ''}
        channelMissing={channelId === null}
        fetchMsgsFromId={win.fetchMsgsFromId ?? null}
        surface="floating"
        hoverPortalRef={hoverPortalRef}
        resolveError={resolveError}
        variant="desktop"
        deepLinkMessageId={win.fetchMsgsFromId ?? null}>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <MessageFeed showScrollToBottom className="min-h-[180px]" />
          <div
            aria-hidden="true"
            className="from-base-100 pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t to-transparent"
          />
        </div>
        <ChannelComposer className="w-full shrink-0" />
      </ChatroomProvider>

      <div ref={hoverPortalRef} data-chat-hover-portal="true" />
    </section>
  )
}
