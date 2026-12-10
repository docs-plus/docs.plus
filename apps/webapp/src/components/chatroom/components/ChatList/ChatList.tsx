import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import type { ChatItem } from '@components/chatroom/types/chat-items'
import { computeItemKey } from '@components/chatroom/types/chat-items'
import type { ChatroomVariant } from '@components/chatroom/types/chatroom.types'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  type ListScrollLocation,
  VirtuosoMessageList,
  VirtuosoMessageListLicense,
  type VirtuosoMessageListMethods,
  type VirtuosoMessageListProps
} from '@virtuoso.dev/message-list'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react'

import { AtBottomTracker } from './AtBottomTracker'
import { ItemContent } from './ItemContent'
import { MessagesEmptyState } from './MessagesEmptyState'
import { PaginationLoader } from './PaginationLoader'
import { StickyDayHeader } from './StickyDayHeader'

export type ChatListContext = {
  onAtBottomChange: (atBottom: boolean) => void
  currentUserId: string | null
  variant: keyof ChatroomVariant
  loadingOlder: boolean
  loadingNewer: boolean
}

/**
 * Module-scope so identity stays stable across renders: Virtuoso silently
 * drops captured props if `Header` / `Footer` re-mount (inline or memoized
 * closures both re-mount). Changing values flow through the `context` prop
 * and are read from the `{ context }` slot here.
 */
const ChatListHeader: VirtuosoMessageListProps<ChatItem, ChatListContext>['Header'] = ({
  context
}) => (context.loadingOlder ? <PaginationLoader /> : null)

const ChatListFooter: VirtuosoMessageListProps<ChatItem, ChatListContext>['Footer'] = ({
  context
}) => (
  <>
    {context.loadingNewer ? <PaginationLoader /> : null}
    <AtBottomTracker onChange={context.onAtBottomChange} />
  </>
)

export type ChatListProps = {
  onAtBottomChange: (atBottom: boolean) => void
  onLastVisibleIndexChange?: (index: number) => void
  initialData?: ChatItem[]
  loadingOlder?: boolean
  loadOlder?: () => Promise<void> | void
  hasMoreOlder?: boolean
  loadNewer?: () => Promise<void> | void
  loadingNewer?: boolean
  currentUserId?: string | null
  variant?: keyof ChatroomVariant
}

/**
 * Virtuoso has no `startReached`/`endReached`; both ends are wired through
 * `onScroll`, firing within these px of the respective viewport edge.
 * Re-entry is gated inside `useChannelMessages` (loadingOlderRef /
 * loadingNewerRef, dataIncludesTailRef), so a per-scroll-tick call is safe.
 */
const LOAD_OLDER_PX_THRESHOLD = 80
const LOAD_NEWER_PX_THRESHOLD = 80

export const ChatList = forwardRef<
  VirtuosoMessageListMethods<ChatItem, ChatListContext>,
  ChatListProps
>(
  (
    {
      onAtBottomChange,
      onLastVisibleIndexChange,
      initialData = [],
      loadingOlder = false,
      loadOlder,
      hasMoreOlder = false,
      loadNewer,
      loadingNewer = false,
      currentUserId = null,
      variant = 'desktop'
    },
    externalRef
  ) => {
    const internalRef = useRef<VirtuosoMessageListMethods<ChatItem, ChatListContext>>(null)
    useImperativeHandle(externalRef, () => internalRef.current!)
    const chatroomCtx = useOptionalChatroomContext()
    const effectiveDesktopLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
    const activeHeadingId = chatroomCtx?.headingId
    const surface = chatroomCtx?.surface ?? (variant === 'mobile' ? 'mobile' : 'docked')
    const isWindowTransitioning = chatroomCtx?.isWindowTransitioning
    const prevDesktopLayoutRef = useRef(effectiveDesktopLayout)
    const lastScrollAnchorRef = useRef<{ index: number; isAtBottom: boolean } | null>(null)

    useEffect(() => {
      lastScrollAnchorRef.current = null
    }, [activeHeadingId])

    useEffect(() => {
      if (variant !== 'desktop' || surface === 'floating') return
      if (prevDesktopLayoutRef.current === effectiveDesktopLayout) return
      prevDesktopLayoutRef.current = effectiveDesktopLayout

      desktopPadGeometryActions.pulseTransition()
      const anchor = lastScrollAnchorRef.current
      if (!anchor || anchor.isAtBottom) return

      const frame = window.requestAnimationFrame(() => {
        const items = internalRef.current?.data.get()
        if (!items || anchor.index < 0 || anchor.index >= items.length) return
        internalRef.current?.scrollToItem({
          index: anchor.index,
          align: 'end',
          behavior: 'instant'
        })
      })
      return () => window.cancelAnimationFrame(frame)
    }, [effectiveDesktopLayout, surface, variant])

    const context = useMemo<ChatListContext>(
      () => ({
        onAtBottomChange,
        currentUserId,
        variant,
        loadingOlder,
        loadingNewer
      }),
      [onAtBottomChange, currentUserId, variant, loadingOlder, loadingNewer]
    )
    const onScroll = useCallback(
      (location: ListScrollLocation) => {
        // Suppress cursor advances and edge pagination while the host window resizes or switches,
        // so viewport height shifts never irreversibly mark unread messages as read.
        const transitioning = isWindowTransitioning
          ? isWindowTransitioning()
          : variant === 'desktop' && useDesktopPadGeometry.getState().isTransitioning()
        if (transitioning) return

        if (typeof location.lastVisibleItemIndex === 'number') {
          lastScrollAnchorRef.current = {
            index: location.lastVisibleItemIndex,
            isAtBottom: Boolean(location.isAtBottom)
          }
        }
        // `useVirtuosoLocation` re-renders only on coarse signals (isAtBottom
        // flips), never on index changes inside the viewport. `onScroll` is
        // the only surface emitting `lastVisibleItemIndex` per scroll tick,
        // which the read-cursor needs to advance as the user scans.
        if (onLastVisibleIndexChange && typeof location.lastVisibleItemIndex === 'number') {
          onLastVisibleIndexChange(location.lastVisibleItemIndex)
        }
        // listOffset is the distance between list top and viewport top;
        // 0 means at top, slightly-negative means just-past-top. Threshold
        // covers momentum scroll where we want to prefetch a bit early.
        if (loadOlder && hasMoreOlder && location.listOffset >= -LOAD_OLDER_PX_THRESHOLD) {
          void loadOlder()
        }
        // Mirror for the bottom edge; positive `bottomOffset` means unloaded
        // list below. No `hasMoreNewer` flag is needed — the hook's own
        // `dataIncludesTailRef` guard disarms loadNewer once the live tail
        // is reached.
        if (loadNewer && location.bottomOffset <= LOAD_NEWER_PX_THRESHOLD) {
          void loadNewer()
        }
      },
      [isWindowTransitioning, loadOlder, hasMoreOlder, loadNewer, onLastVisibleIndexChange, variant]
    )
    // The license wraps the one list here, so the pad shell carries no Virtuoso code.
    return (
      <VirtuosoMessageListLicense licenseKey={process.env.NEXT_PUBLIC_VIRTUOSO_LICENSE ?? ''}>
        <VirtuosoMessageList<ChatItem, ChatListContext>
          ref={internalRef}
          initialData={initialData}
          context={context}
          computeItemKey={computeItemKey}
          ItemContent={ItemContent}
          StickyHeader={StickyDayHeader}
          Header={ChatListHeader}
          Footer={ChatListFooter}
          EmptyPlaceholder={MessagesEmptyState}
          onScroll={onScroll}
          shortSizeAlign="bottom-smooth"
          style={{ height: '100%', overscrollBehavior: 'contain' }}
        />
      </VirtuosoMessageListLicense>
    )
  }
)
ChatList.displayName = 'ChatList'
