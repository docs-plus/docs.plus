import { useChannelUnread, useReadCursor } from '@services/channelUnread'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useAuthStore, useChatStore } from '@stores'
import {
  createTransitionGate,
  DESKTOP_LAYOUT_TRANSITION_GATE_MS
} from '@utils/resolveDesktopPadGeometry'
import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  ChatroomContext,
  useChatroomContext,
  useOptionalChatroomContext
} from './chatroomContextBase'
import { useChannelMessages } from './hooks/useChannelMessages'
import { useChannelMetadata } from './hooks/useChannelMetadata'
import { type BufferedArrival, useChannelRealtime } from './hooks/useChannelRealtime'
import { useJumpTo } from './hooks/useJumpTo'
import { flashMessage } from './hooks/useMessageHighlight'
import { useScrollToMessage } from './hooks/useScrollToMessage'
import { useSendMessage } from './hooks/useSendMessage'
import { useComposerAttachmentsStore } from './stores/composerAttachmentsStore'
import type { ChatItem } from './types/chat-items'
import { ChatroomContextValue, type ChatroomSurface, ChatroomVariant } from './types/chatroom.types'
import type { ChannelFeedMode } from './utils/channelFeedProjection'
import { clearFeedSpoilerReveal } from './utils/feedSpoilerReveal'
import {
  MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS,
  scheduleMessageFlash,
  scrollFlashGate
} from './utils/messageJumpTiming'
import type { AnchorKind } from './utils/messageWindow'
import { findMessageItemIndex } from './utils/messageWindow'
import { openComposerSignIn } from './utils/openComposerSignIn'

export { useChatroomContext, useOptionalChatroomContext }

export const ChatroomProvider: React.FC<{
  /** The resolved channel row, or '' while it resolves or when the heading has none. */
  channelId: string
  /** Optional per-window identifier (defaults to `'docked'` for Dock/Full/Mobile). */
  windowId?: string
  /** Optional per-window headingId (defaults to `useChatStore.chatRoom.headingId`). */
  headingId?: string
  /** Surface kind (`'docked' | 'floating' | 'mobile'`). */
  surface?: ChatroomSurface
  /** Optional per-window hover portal ref. */
  hoverPortalRef?: React.RefObject<HTMLDivElement | null>
  /** A failed resolve (useHeadingChannel). It wins over loading, like a metadata error. */
  resolveError?: unknown
  variant: keyof ChatroomVariant
  deepLinkMessageId?: string | null
  children: React.ReactNode
}> = ({
  channelId,
  windowId = 'docked',
  headingId: propHeadingId,
  surface: propSurface,
  hoverPortalRef: externalHoverPortalRef,
  resolveError = null,
  variant,
  deepLinkMessageId = null,
  children
}) => {
  const storeHeadingId = useChatStore((s) => s.chatRoom.headingId ?? '')
  const headingId = propHeadingId ?? storeHeadingId
  const surface: ChatroomSurface = propSurface ?? (variant === 'mobile' ? 'mobile' : 'docked')
  const internalHoverPortalRef = useRef<HTMLDivElement | null>(null)
  const hoverPortalRef = externalHoverPortalRef ?? internalHoverPortalRef
  const feedRef = useRef<HTMLDivElement | null>(null)
  const windowTransitionGateRef = useRef(createTransitionGate(DESKTOP_LAYOUT_TRANSITION_GATE_MS))
  const listRef = useRef<VirtuosoMessageListMethods<ChatItem, unknown> | null>(null)

  useEffect(() => {
    if (surface === 'floating') {
      windowTransitionGateRef.current.pulse()
    }
  }, [surface, channelId])

  const isWindowTransitioning = useCallback(() => {
    if (surface === 'floating') return windowTransitionGateRef.current.isTransitioning()
    return variant === 'desktop' && useDesktopPadGeometry.getState().isTransitioning()
  }, [surface, variant])
  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  const [newCount, setNewCount] = useState(0)
  const [hasMention, setHasMention] = useState(false)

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

  const anchorKind: AnchorKind = useMemo(
    () => (deepLinkMessageId ? 'message_id' : 'first_unread'),
    [deepLinkMessageId]
  )

  const { error: metadataError, isChannelDataLoaded } = useChannelMetadata(channelId)
  const advanceRef = useRef<(idx: number) => void>(() => {})
  const onInitialVisible = useCallback((idx: number) => {
    advanceRef.current(idx)
  }, [])
  const onListScrollSettled = useCallback(() => {
    if (!deepLinkMessageId) return
    scheduleMessageFlash(flashMessage, deepLinkMessageId, MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
  }, [deepLinkMessageId])
  const [feedMode, setFeedMode] = useState<ChannelFeedMode>('all')
  const {
    loading: messagesLoading,
    oldestSeqRef,
    newestSeqRef,
    dataIncludesTailRef,
    loadOlder,
    hasMoreOlder,
    setHasMoreOlder,
    loadingOlder,
    loadNewer,
    loadingNewer
  } = useChannelMessages({
    channelId,
    listRef,
    anchorKind,
    anchorValue: deepLinkMessageId,
    onInitialVisible,
    onListScrollSettled,
    feedMode
  })

  const readCursor = useReadCursor(channelId)

  const handleBufferedArrival = useCallback((delta: BufferedArrival) => {
    setNewCount((n) => n + delta.count)
    if (delta.hasMention) setHasMention(true)
  }, [])

  useChannelRealtime({
    channelId,
    listRef,
    newestSeqRef,
    dataIncludesTailRef,
    currentUserId,
    currentUsername,
    onBufferedArrival: handleBufferedArrival,
    onTailAppend: readCursor.onTailAppend,
    feedMode
  })
  const windowSeqRefs = useMemo(
    () => ({
      oldestSeqRef,
      newestSeqRef,
      dataIncludesTailRef,
      setHasMoreOlder
    }),
    [oldestSeqRef, newestSeqRef, dataIncludesTailRef, setHasMoreOlder]
  )
  const scrollToMessage = useScrollToMessage(channelId, listRef, windowSeqRefs, flashMessage)
  const jumpTo = useJumpTo(channelId, listRef, windowSeqRefs)
  const jumpRequest = useChatStore((s) => s.chatRoom.jumpRequest)
  const lastHandledJumpNonceRef = useRef<number>(0)

  useEffect(() => () => scrollFlashGate.invalidate(), [channelId, deepLinkMessageId])

  useEffect(() => {
    setFeedMode('all')
  }, [channelId])

  useEffect(() => {
    if (!jumpRequest || !channelId || !isChannelDataLoaded || messagesLoading) return
    if (jumpRequest.nonce === lastHandledJumpNonceRef.current) return
    lastHandledJumpNonceRef.current = jumpRequest.nonce
    void scrollToMessage(jumpRequest.messageId)
    if (useChatStore.getState().chatRoom.jumpRequest?.nonce === jumpRequest.nonce) {
      useChatStore.getState().setOrUpdateChatRoom('jumpRequest', undefined)
    }
  }, [channelId, isChannelDataLoaded, jumpRequest, messagesLoading, scrollToMessage])

  // Seed from persisted read cursor so the first viewport walk doesn't zero unread.
  useEffect(() => {
    if (!isChannelDataLoaded || !currentUserId) return
    const member = useChatStore.getState().channelMembers.get(channelId)?.get(currentUserId)
    const lastReadSeq = (member as { last_read_seq?: number } | undefined)?.last_read_seq ?? 0
    if (lastReadSeq > 0) readCursor.seedPersistedSeq(lastReadSeq)
  }, [channelId, currentUserId, isChannelDataLoaded, readCursor])

  const snapToPresent = useCallback(async () => {
    setNewCount(0)
    setHasMention(false)
    await jumpTo()
  }, [jumpTo])

  const { send, retry } = useSendMessage({
    channelId,
    listRef,
    dataIncludesTailRef,
    snapToPresent,
    onAuthRequired: openComposerSignIn,
    feedMode
  })

  // Advance read cursor only when the rendered window includes the live tail.
  const onAtBottomChange = useCallback(
    (b: boolean) => {
      if (isWindowTransitioning()) return
      atBottomRef.current = b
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

  const onLastVisibleIndexChange = useCallback(
    (index: number) => {
      readCursor.observeVisible(listRef.current?.data.get() ?? [], index)
    },
    [readCursor]
  )
  useEffect(() => {
    advanceRef.current = onLastVisibleIndexChange
  }, [onLastVisibleIndexChange])

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E !== 'true') return
    ;(window as any).__chatTestApi = {
      scrollToItem: (id: string, align?: any, behavior?: any) => {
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
      delete (window as any).__chatTestApi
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
