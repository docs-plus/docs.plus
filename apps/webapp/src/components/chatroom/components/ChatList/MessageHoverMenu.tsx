import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { HoverMenu, type HoverMenuProps } from '@components/ui/HoverMenu'
import type { OffsetOptions } from '@floating-ui/react'
import { useCallback } from 'react'

const MESSAGE_HOVER_OFFSET: OffsetOptions = { mainAxis: -14, crossAxis: -16 }

/**
 * `boundary` is `.message-feed`, scoped to the current window via `ChatroomContext.feedRef`
 * (or nearest `[data-chat-hover-portal]` / `.message-feed` fallback). Portal + `z-30` yield
 * to JumpToPresent (`z-40`) inside each window's stacking context.
 */
export const MessageHoverMenu = ({
  placement = 'top-end',
  offset = MESSAGE_HOVER_OFFSET,
  ariaLabel = 'Message actions',
  ...props
}: HoverMenuProps) => {
  const ctx = useOptionalChatroomContext()
  const feedRef = ctx?.feedRef
  const hoverPortalRef = ctx?.hoverPortalRef

  const getFeed = useCallback(() => {
    if (feedRef?.current) return feedRef.current
    if (typeof document === 'undefined') return null
    return document.querySelector('.message-feed')
  }, [feedRef])

  return (
    <HoverMenu
      {...props}
      placement={placement}
      offset={offset}
      ariaLabel={ariaLabel}
      scrollParent={getFeed}
      boundary={getFeed}
      portalRoot={hoverPortalRef}
      menuClassName="z-30"
    />
  )
}
