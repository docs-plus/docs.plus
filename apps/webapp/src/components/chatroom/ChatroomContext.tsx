import { useChannelUnread, useReadCursor } from '@services/channelUnread'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  DOCKED_WINDOW_ID,
  selectWindowById,
  useAuthStore,
  useChatStore,
  useChatWindowsStore
} from '@stores'
import {
  createTransitionGate,
  DESKTOP_LAYOUT_TRANSITION_GATE_MS
} from '@utils/resolveDesktopPadGeometry'
import type { ItemLocationWithAlign, VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import {
  ChatroomContext,
  useChatroomContext,
  useOptionalChatroomContext
} from './chatroomContextBase'
import { useChannelMetadata } from './hooks/useChannelMetadata'
import type { BufferedArrival } from './hooks/useChannelRealtime'
import { useChannelStream } from './hooks/useChannelStream'
import { useComposerAttachmentsStore } from './stores/composerAttachmentsStore'
import type { ChatItem } from './types/chat-items'
import { ChatroomContextValue, type ChatroomSurface, ChatroomVariant } from './types/chatroom.types'
import type { ChannelFeedMode } from './utils/channelFeedProjection'
import { clearFeedSpoilerReveal } from './utils/feedSpoilerReveal'
import type { AnchorKind } from './utils/messageWindow'
import { findMessageItemIndex } from './utils/messageWindow'
import { openComposerSignIn } from './utils/openComposerSignIn'

export { useChatroomContext, useOptionalChatroomContext }

export const ChatroomProvider: React.FC<{
  /** The resolved channel row, or '' while it resolves or when the heading has none. */
  channelId: string
  /** True when `useHeadingChannel` confirmed this heading has no channel row yet (`channelId === null`). */
  channelMissing?: boolean
  /** Optional per-window identifier (defaults to `DOCKED_WINDOW_ID` for Dock/Full/Mobile). */
  windowId?: string
  /** Optional per-window headingId (defaults to the window's `headingId` in `useChatWindowsStore`). */
  headingId?: string
  /** Optional anchor message ID stored on this window for deep-link validation. */
  fetchMsgsFromId?: string | null
  surface?: ChatroomSurface
  hoverPortalRef?: React.RefObject<HTMLDivElement | null>
  /** A failed resolve (useHeadingChannel). It wins over loading, like a metadata error. */
  resolveError?: unknown
  variant: keyof ChatroomVariant
  deepLinkMessageId?: string | null
  children: React.ReactNode
}> = ({
  channelId,
  channelMissing: propChannelMissing,
  windowId = DOCKED_WINDOW_ID,
  headingId: propHeadingId,
  fetchMsgsFromId: propFetchMsgsFromId,
  surface: propSurface,
  hoverPortalRef: externalHoverPortalRef,
  resolveError = null,
  variant,
  deepLinkMessageId = null,
  children
}) => {
  const { storeHeadingId, storeChannelMissing, storeFetchMsgsFromId, jumpRequest } =
    useChatWindowsStore(
      useShallow((s) => {
        const win = selectWindowById(s, windowId)
        return {
          storeHeadingId: win?.headingId ?? '',
          storeChannelMissing: win?.channelId === null,
          storeFetchMsgsFromId: win?.fetchMsgsFromId ?? null,
          jumpRequest: win?.jumpRequest
        }
      })
    )
  const headingId = propHeadingId ?? storeHeadingId
  const channelMissing = propChannelMissing ?? storeChannelMissing
  const fetchMsgsFromId = propFetchMsgsFromId ?? storeFetchMsgsFromId
  const surface: ChatroomSurface = propSurface ?? (variant === 'mobile' ? 'mobile' : 'docked')
  const internalHoverPortalRef = useRef<HTMLDivElement | null>(null)
  const hoverPortalRef = externalHoverPortalRef ?? internalHoverPortalRef
  const feedRef = useRef<HTMLDivElement | null>(null)
  const windowTransitionGateRef = useRef<ReturnType<typeof createTransitionGate> | null>(null)
  const listRef = useRef<VirtuosoMessageListMethods<ChatItem, unknown> | null>(null)

  useEffect(() => {
    if (surface === 'floating') {
      if (!windowTransitionGateRef.current) {
        windowTransitionGateRef.current = createTransitionGate(DESKTOP_LAYOUT_TRANSITION_GATE_MS)
      }
      windowTransitionGateRef.current.pulse()
    }
  }, [surface, channelId])

  const isWindowTransitioning = useCallback(() => {
    if (surface === 'floating') return windowTransitionGateRef.current?.isTransitioning() ?? false
    return variant === 'desktop' && useDesktopPadGeometry.getState().isTransitioning()
  }, [surface, variant])
  const [atBottom, setAtBottom] = useState(true)
  const [newCount, setNewCount] = useState(0)
  const [hasMention, setHasMention] = useState(false)
  const [feedMode, setFeedMode] = useState<ChannelFeedMode>('all')

  const profile = useAuthStore((s) => s.profile)
  const currentUserId = profile?.id ?? null
  const currentUsername = profile?.username ?? null

  // The jump chip reads persisted unread through useChannelUnread.
  const unreadCount = useChannelUnread({ channelId })
  const markReadNonce = useChatStore((s) => s.markReadNonce)

  // External Mark-as-read (e.g. Full Chat TOC context menu) bumps markReadNonce;
  // clear session buffered arrival counters so NewMessagesBanner does not linger.
  useEffect(() => {
    if (markReadNonce === 0) return
    if (useChatStore.getState().lastMarkedReadChannelId !== channelId) return
    setNewCount(0)
    setHasMention(false)
  }, [channelId, markReadNonce])

  const anchorKind: AnchorKind = deepLinkMessageId ? 'message_id' : 'first_unread'

  const { error: metadataError, isChannelDataLoaded } = useChannelMetadata({
    channelId,
    headingId,
    channelMissing,
    fetchMsgsFromId
  })

  const readCursor = useReadCursor(channelId)

  const onLastVisibleIndexChange = useCallback(
    (index: number) => {
      readCursor.observeVisible(listRef.current?.data.get() ?? [], index)
    },
    [readCursor]
  )

  const handleBufferedArrival = useCallback((delta: BufferedArrival) => {
    setNewCount((n) => n + delta.count)
    if (delta.hasMention) setHasMention(true)
  }, [])

  const resetBufferedArrivals = useCallback(() => {
    setNewCount(0)
    setHasMention(false)
  }, [])

  const handleAuthRequired = useCallback(() => {
    openComposerSignIn(windowId)
  }, [windowId])

  const {
    loading: messagesLoading,
    newestSeqRef,
    dataIncludesTailRef,
    loadOlder,
    hasMoreOlder,
    loadingOlder,
    loadNewer,
    loadingNewer,
    snapToPresent,
    scrollToMessage,
    send,
    retry
  } = useChannelStream({
    channelId,
    listRef,
    feedRef,
    anchorKind,
    anchorValue: deepLinkMessageId,
    feedMode,
    currentUserId,
    currentUsername,
    onInitialVisible: onLastVisibleIndexChange,
    onBufferedArrival: handleBufferedArrival,
    onTailAppend: readCursor.onTailAppend,
    onSnapToPresent: resetBufferedArrivals,
    onAuthRequired: handleAuthRequired
  })

  const lastHandledJumpNonceRef = useRef(0)

  useEffect(() => {
    setFeedMode('all')
  }, [channelId])

  useEffect(() => {
    if (!jumpRequest || !channelId || !isChannelDataLoaded || messagesLoading) return
    if (jumpRequest.nonce === lastHandledJumpNonceRef.current) return
    lastHandledJumpNonceRef.current = jumpRequest.nonce
    void scrollToMessage(jumpRequest.messageId)
    useChatWindowsStore.getState().clearWindowJumpRequest(windowId, jumpRequest.nonce)
  }, [channelId, isChannelDataLoaded, jumpRequest, messagesLoading, scrollToMessage, windowId])

  // Seed from persisted read cursor so the first viewport walk doesn't zero unread.
  useEffect(() => {
    if (!isChannelDataLoaded || !currentUserId) return
    const member = useChatStore.getState().channelMembers.get(channelId)?.get(currentUserId)
    const lastReadSeq = (member as { last_read_seq?: number } | undefined)?.last_read_seq ?? 0
    if (lastReadSeq > 0) readCursor.seedPersistedSeq(lastReadSeq)
  }, [channelId, currentUserId, isChannelDataLoaded, readCursor])

  // Advance read cursor only when the rendered window includes the live tail.
  const onAtBottomChange = useCallback(
    (b: boolean) => {
      if (isWindowTransitioning()) return
      setAtBottom(b)
      if (!b) {
        readCursor.setAtTail(false)
        return
      }
      if (!dataIncludesTailRef.current) return
      readCursor.setAtTail(true, newestSeqRef.current ?? undefined)
    },
    [readCursor, newestSeqRef, dataIncludesTailRef, isWindowTransitioning]
  )

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E !== 'true') return
    const testWindow = window as Window & {
      __chatTestApi?: {
        scrollToItem: (
          id: string,
          align?: ItemLocationWithAlign['align'],
          behavior?: ItemLocationWithAlign['behavior']
        ) => void
        clearFeedSpoilerReveal: typeof clearFeedSpoilerReveal
        resetComposerAttachments: () => void
      }
    }
    testWindow.__chatTestApi = {
      scrollToItem: (id, align, behavior) => {
        const items = listRef.current?.data.get() ?? []
        const idx = findMessageItemIndex(items, id)
        if (idx < 0) return
        listRef.current?.scrollToItem({
          index: idx,
          align: align ?? 'center',
          behavior: behavior ?? 'instant'
        })
      },
      clearFeedSpoilerReveal,
      resetComposerAttachments: () => useComposerAttachmentsStore.getState().pruneExceptKeys([])
    }
    return () => {
      delete testWindow.__chatTestApi
    }
  }, [])

  let errorMsg: string | null = null
  const loadError = resolveError ?? metadataError
  if (loadError) {
    errorMsg = loadError instanceof Error ? loadError.message : String(loadError)
  }

  const isFeedReady = isChannelDataLoaded && !messagesLoading && !errorMsg

  const value = useMemo<ChatroomContextValue>(
    () => ({
      windowId,
      headingId,
      surface,
      hoverPortalRef,
      feedRef,
      isWindowTransitioning,
      channelId,
      variant,
      error: errorMsg,
      isChannelDataLoaded,
      isFeedReady,
      listRef,
      send,
      retry,
      scrollToMessage,
      snapToPresent,
      atBottom,
      newCount,
      hasMention,
      unreadCount,
      onAtBottomChange,
      onLastVisibleIndexChange,
      loadOlder,
      hasMoreOlder,
      loadingOlder,
      loadNewer,
      loadingNewer,
      currentUserId,
      feedMode,
      setFeedMode
    }),
    [
      windowId,
      headingId,
      surface,
      hoverPortalRef,
      isWindowTransitioning,
      channelId,
      variant,
      errorMsg,
      isChannelDataLoaded,
      isFeedReady,
      send,
      retry,
      scrollToMessage,
      snapToPresent,
      atBottom,
      newCount,
      hasMention,
      unreadCount,
      onAtBottomChange,
      onLastVisibleIndexChange,
      loadOlder,
      hasMoreOlder,
      loadingOlder,
      loadNewer,
      loadingNewer,
      currentUserId,
      feedMode
    ]
  )

  return <ChatroomContext.Provider value={value}>{children}</ChatroomContext.Provider>
}
