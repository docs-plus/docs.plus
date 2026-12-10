import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { PAD_CHAT_REGION_ID } from '@components/pages/document/components/SkipToPadMain'
import ResizeHandle from '@components/ui/ResizeHandle'
import {
  desktopPadGeometryActions,
  useDesktopChatSash,
  useDesktopPadGeometry
} from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import { selectDockedHeadingId, selectDocumentId, useChatWindowsStore, useStore } from '@stores'
import { CHAT_DEFAULT_HEIGHT, CHAT_DEFAULT_WIDTH } from '@utils/resolveDesktopPadGeometry'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useState } from 'react'

const ChannelDetailsPanel = dynamic(
  () => import('@components/chatroom/components/ChannelDetails').then((m) => m.ChannelDetailsPanel),
  { ssr: false }
)

type Props = {
  children: React.ReactNode
  /** Plays `doc-content-in` on initial open from closed; false across channel switches. */
  animateEntry?: boolean
}

/**
 * Desktop chatroom panel across Bottom Dock, Right Dock, and Full Chat Mode.
 * Flat L0 docked seams (no drop shadow in light mode); opacity-only entry (composer transform ban).
 */
export const ChatroomPanelLayout = ({ children, animateEntry = true }: Props) => {
  const handleSnapClose = useCallback(() => {
    headingChat.close('interactive')
  }, [])
  const chatroomCtx = useOptionalChatroomContext()
  const { containerRef, layout, isResizing, isContentHidden, sashProps } = useDesktopChatSash({
    onSnapClose: handleSnapClose
  })
  const inspectorMode = useDesktopPadGeometry((g) => g.inspectorMode)
  const effectiveInspectorWidth = useDesktopPadGeometry((g) => g.effectiveInspectorWidth)
  const closeInspector = useCallback(() => {
    desktopPadGeometryActions.setInspectorOpen(false)
  }, [])
  const headingTitle = useChatWindowsStore((state) => state.docked?.headingPath.at(-1)?.text ?? '')
  const headingId = useChatWindowsStore(selectDockedHeadingId)
  const workspaceId = useStore(selectDocumentId)
  const docTitle = useStore((state) => state.settings.metadata?.title)
  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const regionLabel = headingTitle
    ? `Chat: ${headingTitle}`
    : isWorkspaceChat
      ? docTitle
        ? `Chat: ${docTitle}`
        : 'Document chat'
      : 'Heading chat'

  const [entryAnimating, setEntryAnimating] = useState(animateEntry)
  const isBottom = layout === 'bottom'
  const isRight = layout === 'right'
  const isFull = layout === 'full'

  // Escape Layer 6: mounted directly on the panel so it still works when MessageComposer
  // unmounts on read-only, join, loading, or error channels. Never closes Bottom/Right Dock.
  useEffect(() => {
    if (!isFull) return

    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!padOverlays.canRun('full-chat-exit')) return

      event.preventDefault()
      headingChat.setLayout('reveal-document', { rescueFocus: true })
    }

    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [isFull])

  const panelStyle = isBottom
    ? { height: `var(--chat-panel-height, ${CHAT_DEFAULT_HEIGHT}px)` }
    : isRight
      ? { width: `var(--chat-panel-width, ${CHAT_DEFAULT_WIDTH}px)` }
      : undefined

  const showDetails = isFull && inspectorMode !== 'closed'

  return (
    <div
      ref={containerRef}
      style={panelStyle}
      className={twMerge(
        'flex flex-row',
        isBottom && 'border-base-300 absolute inset-x-0 bottom-0 z-[42] w-full border-t',
        isRight && 'relative z-[40] h-full shrink-0',
        isFull && 'absolute inset-0 z-[40] size-full',
        !isBottom && !isRight && !isFull && 'min-h-0 flex-1'
      )}>
      {sashProps && (
        <ResizeHandle
          data-resize-sash="chat"
          aria-label="Resize chat panel"
          className="z-50"
          {...sashProps}
        />
      )}

      <div
        id={PAD_CHAT_REGION_ID}
        tabIndex={-1}
        role={isFull ? 'main' : 'region'}
        data-chat-layout={layout}
        aria-label={regionLabel}
        className={twMerge(
          'group/chat bg-base-100 focus-visible:ring-primary @container/chat relative flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset',
          entryAnimating && 'motion-safe:animate-[doc-content-in_200ms_ease-out_both]'
        )}
        onAnimationEnd={(e) => {
          if (e.animationName === 'doc-content-in') setEntryAnimating(false)
        }}>
        <div
          className={twMerge(
            'flex min-h-0 flex-1 flex-col',
            !isResizing &&
              'motion-safe:transition-opacity motion-safe:duration-[var(--motion-overlay-in)] motion-safe:ease-out',
            isContentHidden ? 'pointer-events-none overflow-hidden opacity-0' : 'opacity-100'
          )}>
          {children}
        </div>

        {/* Portal target for the message hover menu — lives inside the
            chatroom panel's stacking context so the menu's z-30 plays
            inside the same context as the toolbar and jump-to-present (both z-40).
            Empty by default; FloatingPortal appends children at runtime. */}
        <div ref={chatroomCtx?.hoverPortalRef} data-chat-hover-portal="true" />
      </div>

      {showDetails && inspectorMode === 'overlay' && (
        <div
          aria-hidden="true"
          data-testid="chat-details-scrim"
          onClick={closeInspector}
          className="bg-base-content/15 absolute inset-x-0 top-12 bottom-0 z-[43] pointer-coarse:top-[52px]"
        />
      )}

      {showDetails && (
        <ChannelDetailsPanel
          mode={inspectorMode}
          width={effectiveInspectorWidth}
          onClose={closeInspector}
        />
      )}
    </div>
  )
}
