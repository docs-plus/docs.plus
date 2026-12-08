import { ChatroomProvider } from '@components/chatroom/ChatroomContext'
import ChannelComposer from '@components/chatroom/components/ChannelComposer/ChannelComposer'
import { useRovingToolbar } from '@components/chatroom/components/ChatroomToolbar/hooks/useRovingToolbar'
import MessageFeed from '@components/chatroom/components/MessageFeed/MessageFeed'
import { useSectionEditors } from '@components/chatroom/hooks/useSectionEditors'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { resolveHeadingBreadcrumbs } from '@components/chatroom/utils/buildHeadingPath'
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
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import { padUrl } from '@services/padUrl'
import { type ChatWindow, selectDocumentId, useFloatingWindowsStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { formatCappedCount } from '@utils/formatCappedCount'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { FLOAT_CARD_DEFAULT_WIDTH } from '@utils/solveFloatingTraySlots'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useFloatingHeadingChannel } from './useFloatingHeadingChannel'

type Props = {
  win: ChatWindow
  isFocused: boolean
  editorWidth: number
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

export const FloatingChatCard = ({ win, isFocused, editorWidth }: Props) => {
  const cardRef = useRef<HTMLDivElement>(null)
  const hoverPortalRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  const workspaceId = useStore(selectDocumentId) ?? ''
  const docTitle = useStore((s) => s.settings.metadata?.title?.trim() || 'Document chat')
  const editor = useStore((s) => s.settings.editor.instance)
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)

  const isWorkspaceChat = Boolean(win.headingId && workspaceId && win.headingId === workspaceId)
  const liveCrumbs = useMemo(() => {
    if (isWorkspaceChat) return null
    if (editor && !editor.isDestroyed) {
      return resolveHeadingBreadcrumbs(editor, win.headingId)
    }
    return win.headingPath.length > 0 ? win.headingPath : null
  }, [editor, isWorkspaceChat, win.headingId, win.headingPath])

  const leafTitle = isWorkspaceChat
    ? docTitle
    : liveCrumbs?.at(-1)?.text?.trim() || win.headingPath.at(-1)?.text?.trim() || 'Section chat'
  const parentTitle =
    !isWorkspaceChat && liveCrumbs && liveCrumbs.length > 1
      ? (liveCrumbs[liveCrumbs.length - 2]?.text?.trim() ?? '')
      : ''

  const { channelId, error: resolveError } = useFloatingHeadingChannel(win.headingId, win.channelId)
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
    useFloatingWindowsStore.getState().focusFloating(win.id)
  }, [win.id])

  const handleShade = useCallback(() => {
    composerEditorRegistry.flushDraft(win.id)
    useFloatingWindowsStore.getState().shadeFloating(win.id, true, editorWidth)
  }, [editorWidth, win.id])

  const handleClose = useCallback(() => {
    composerEditorRegistry.flushDraft(win.id)
    useFloatingWindowsStore.getState().closeFloating(win.id)
  }, [win.id])

  const handleExpandFull = useCallback(() => {
    headingChat.expandFloatToFullChat(win.headingId)
  }, [win.headingId])

  const handleDock = useCallback(
    (side: 'right' | 'bottom') => {
      composerEditorRegistry.flushAllDrafts()
      headingChat.open({
        kind: 'heading',
        headingId: win.headingId,
        layout: side,
        focusComposer: true,
        syncUrl: 'replace'
      })
    },
    [win.headingId]
  )

  const handleJumpToSection = useCallback(() => {
    if (!isWorkspaceChat) arriveAtHeading(win.headingId)
  }, [isWorkspaceChat, win.headingId])

  // Escape Layer 6 (Floating card blur): when Escape is pressed inside this focused floating
  // card and no modal/menu/popover/composer-memory handled it, blur to #pad-main without closing.
  useEffect(() => {
    const el = cardRef.current
    if (!el) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!padOverlays.canRun('chat-layout')) return

      event.preventDefault()
      event.stopPropagation()
      const active = document.activeElement
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur()
      }
      document.getElementById(PAD_MAIN_ID)?.focus({ preventScroll: true })
    }

    el.addEventListener('keydown', onKeyDown)
    return () => el.removeEventListener('keydown', onKeyDown)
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
                className="bg-base-content/[0.11] text-base-content inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums">
                {formatCappedCount(unreadCount)}
              </span>
            )}
          </span>
          {subtitleText && (
            <span className="text-base-content/60 truncate text-[11px] leading-tight">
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
            {!isWorkspaceChat && (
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

      {/* Mounted ChatroomProvider for this open floating window (unmounts strictly on shade/park). */}
      <ChatroomProvider
        key={`${win.id}:${channelId ?? ''}`}
        windowId={win.id}
        headingId={win.headingId}
        channelId={channelId ?? ''}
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
