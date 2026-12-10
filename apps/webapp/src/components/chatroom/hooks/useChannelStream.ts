import type {
  ChatItem,
  MessageItem,
  MessageRow,
  MessageRowUserDetails
} from '@components/chatroom/types/chat-items'
import { isDay, isMessage } from '@components/chatroom/types/chat-items'
import type { SendDraft, SendResult } from '@components/chatroom/types/send.types'
import {
  type ChannelFeedMode,
  feedCatchupRpc,
  isMediaOnlyFeedMode,
  showOptimisticMessageInFeed
} from '@components/chatroom/utils/channelFeedProjection'
import { profileToMessageRowUserDetails } from '@components/chatroom/utils/chatUserDetails'
import { fetchMessageWindow } from '@components/chatroom/utils/fetchMessageWindow'
import {
  createMessageFlashScheduler,
  MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS,
  MESSAGE_FLASH_AFTER_SMOOTH_SCROLL_MS
} from '@components/chatroom/utils/messageJumpTiming'
import {
  type AnchorKind,
  applyWindowSeqRefs,
  buildMessageItems,
  findMessageItemIndex,
  type MessageWindow,
  minMaxSeq
} from '@components/chatroom/utils/messageWindow'
import { persistChatMessage, retryChatMessage } from '@components/chatroom/utils/sendChatMessage'
import { useAuthStore } from '@stores'
import { trackEvent } from '@utils/analytics'
import { generateClientMessageId } from '@utils/clientMessageId'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { supabaseClient } from '@utils/supabase'
import type { ItemLocation, VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { type BufferedArrival, useChannelRealtime } from './useChannelRealtime'
import { flashMessage } from './useMessageHighlight'

export type { SendDraft, SendResult } from '@components/chatroom/types/send.types'
export type { AnchorKind, MessageWindow } from '@components/chatroom/utils/messageWindow'

type ListRef = React.MutableRefObject<VirtuosoMessageListMethods<ChatItem, unknown> | null>

const PAGE_LIMIT = 40
const SNAP_TAIL_LIMIT = 80
// Virtuoso lands in about 2 frames. The cap only stops a hang when the list never renders.
const MAX_REPLACE_FRAMES = 30
const MAX_MEASURE_FRAMES = 20
const MAX_SEND_SETTLE_ITERATIONS = 5

/** A status flip can make the last row taller (the failed line), so the list follows it.
 * Virtuoso scrolls only when the list sat at the bottom, so a reader who scrolled up stays put. */
const FOLLOW_ROW_GROWTH = 'smooth' as const

const tailLocation: ItemLocation = {
  index: 'LAST',
  align: 'end',
  behavior: 'instant'
}

/**
 * A purge replace lands only after Virtuoso renders an empty list and waits one frame.
 * Resolve after it lands, or a caller's next append (a send or realtime drain) goes into
 * the old window, and the landing drops it.
 */
const whenReplaced = (
  listRef: ListRef,
  items: ChatItem[],
  isStale?: () => boolean
): Promise<void> =>
  new Promise<void>((resolve) => {
    let frame = 0
    const check = () => {
      if (isStale?.()) {
        resolve()
        return
      }
      const data = listRef.current?.data.get()
      const landed = !data || (items.length === 0 ? data.length === 0 : data.includes(items[0]))
      if (landed || frame++ >= MAX_REPLACE_FRAMES) resolve()
      else requestAnimationFrame(check)
    }
    check()
  })

const pollUntilMeasured = (
  listRef: ListRef,
  isCancelled: () => boolean,
  onReady: (
    loc: ReturnType<VirtuosoMessageListMethods<ChatItem, unknown>['getScrollLocation']> | undefined
  ) => void
): (() => void) => {
  let attempt = 0
  let rafId: number | null = null
  const tick = () => {
    rafId = null
    if (isCancelled()) return
    const loc = listRef.current?.getScrollLocation?.()
    const measured = loc && loc.scrollHeight > loc.visibleListHeight + 1
    if (!measured && attempt < MAX_MEASURE_FRAMES) {
      attempt++
      rafId = requestAnimationFrame(tick)
      return
    }
    onReady(loc)
  }
  rafId = requestAnimationFrame(tick)
  return () => {
    if (rafId != null) cancelAnimationFrame(rafId)
  }
}

const updateOptimisticStatus = (
  listRef: ListRef,
  clientId: string,
  status: 'pending' | 'sent' | 'failed',
  statusError?: string
) => {
  listRef.current?.data.map(
    (i) =>
      isMessage(i) && i.client_id === clientId
        ? {
            ...i,
            status,
            row: { ...i.row, statusError }
          }
        : i,
    FOLLOW_ROW_GROWTH
  )
}

/**
 * Virtuoso's `ItemLocation` is index-based (`number | 'LAST'`), not id-based.
 * Passing `'lastItem'` or `{ id }` silently no-ops and leaves Virtuoso in its
 * empty-placeholder state even after `data.replace` populates the store.
 */
const resolveInitialLocation = (
  win: MessageWindow,
  anchorKind: AnchorKind,
  channelId: string,
  items: ChatItem[]
): ItemLocation => {
  if (anchorKind === 'tail') return tailLocation
  if (anchorKind === 'first_unread' && win.anchor_seq != null) {
    const unreadId = `unread-${channelId}`
    const idx = items.findIndex((i) => i.kind === 'unread' && i.id === unreadId)
    if (idx >= 0) return { index: idx, align: 'start', behavior: 'instant' }
    return tailLocation
  }
  const anchor = win.rows.find((r) => r.seq === win.anchor_seq)
  if (!anchor) return tailLocation
  const idx = findMessageItemIndex(items, anchor.id)
  if (idx < 0) return tailLocation
  return { index: idx, align: 'center', behavior: 'instant' }
}

const buildOptimisticMessageRow = (
  clientId: string,
  channelId: string,
  uid: string,
  draft: SendDraft,
  userDetails: MessageRowUserDetails | null
): MessageRow => {
  const createdAt = new Date().toISOString()
  return {
    id: clientId,
    client_id: clientId,
    channel_id: channelId,
    user_id: uid,
    content: draft.content,
    html: draft.html ?? null,
    medias: (draft.medias ?? null) as MessageRow['medias'],
    type: draft.type ?? null,
    reply_to_message_id: draft.reply_to_message_id ?? null,
    created_at: createdAt,
    updated_at: createdAt,
    deleted_at: null,
    edited_at: null,
    metadata: null,
    reactions: null,
    readed_at: null,
    replied_message_preview: null,
    seq: 0,
    user_details: userDetails
  }
}

const buildOptimisticMessageItem = (
  clientId: string,
  channelId: string,
  uid: string,
  draft: SendDraft,
  userDetails: MessageRowUserDetails | null
): MessageItem => ({
  kind: 'message',
  id: clientId,
  client_id: clientId,
  seq: null,
  status: 'pending',
  row: buildOptimisticMessageRow(clientId, channelId, uid, draft, userDetails)
})

export type ChannelStreamArgs = {
  channelId: string
  listRef: ListRef
  feedRef?: React.RefObject<HTMLDivElement | null>
  anchorKind: AnchorKind
  anchorValue?: string | null
  feedMode?: ChannelFeedMode
  currentUserId: string | null
  currentUsername: string | null
  /** Fires once after the initial replace measures so the read cursor can
   *  catch the bottom-most visible message before any user scroll. */
  onInitialVisible?: (index: number) => void
  /** Fires once when Virtuoso finishes measuring after the initial replace —
   *  for jump UX (flash) separate from read-cursor seeding. */
  onListScrollSettled?: () => void
  onBufferedArrival: (delta: BufferedArrival) => void
  onTailAppend?: (maxSeq: number) => void
  onSnapToPresent?: () => void
  onAuthRequired: () => void
  flash?: (messageId: string) => void
}

export const useChannelStream = ({
  channelId,
  listRef,
  feedRef,
  anchorKind,
  anchorValue,
  feedMode = 'all',
  currentUserId,
  currentUsername,
  onInitialVisible,
  onListScrollSettled,
  onBufferedArrival,
  onTailAppend,
  onSnapToPresent,
  onAuthRequired,
  flash = flashMessage
}: ChannelStreamArgs) => {
  const [loading, setLoading] = useState(true)
  const [hasMoreOlder, setHasMoreOlder] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadingNewer, setLoadingNewer] = useState(false)

  const oldestSeqRef = useRef<number | null>(null)
  const newestSeqRef = useRef<number | null>(null)
  /** False after a non-tail data.replace; gates realtime appends and loadNewer. */
  const dataIncludesTailRef = useRef(true)
  const hasMoreOlderRef = useRef(true)
  const loadingOlderRef = useRef(false)
  const loadingNewerRef = useRef(false)
  const mountedRef = useRef(true)

  // Monotonic guards coordinating window replaces, pagination, jumps, sends, and realtime drains.
  const windowEpochRef = useRef(0)
  const navigationNonceRef = useRef(0)
  const replaceInFlightRef = useRef<Promise<void> | null>(null)
  const initialLoadInFlightRef = useRef<Promise<void> | null>(null)
  const snapInFlightRef = useRef<Promise<void> | null>(null)

  const callbacksRef = useRef({
    onInitialVisible,
    onListScrollSettled,
    onSnapToPresent,
    onAuthRequired,
    flash
  })
  callbacksRef.current = {
    onInitialVisible,
    onListScrollSettled,
    onSnapToPresent,
    onAuthRequired,
    flash
  }

  const updateHasMoreOlder = useCallback((value: boolean) => {
    hasMoreOlderRef.current = value
    setHasMoreOlder(value)
  }, [])

  const mediaOnly = isMediaOnlyFeedMode(feedMode)

  const flashScheduler = useMemo(
    () => createMessageFlashScheduler(feedRef ? () => feedRef.current : undefined),
    [feedRef]
  )

  const windowSeqRefs = useMemo(
    () => ({
      oldestSeqRef,
      newestSeqRef,
      dataIncludesTailRef,
      setHasMoreOlder: updateHasMoreOlder
    }),
    [updateHasMoreOlder]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => () => flashScheduler.invalidate(), [channelId, anchorValue, flashScheduler])

  /**
   * Single window-replace primitive shared by initial load, snapToPresent, and scrollToMessage.
   * Bumps windowEpochRef, aligns seq/tail refs, publishes replaceInFlightRef so realtime drain
   * and own sends pause until Virtuoso's delayed purge-replace lands, then clears on settle.
   */
  const replaceWindow = useCallback(
    (
      win: MessageWindow,
      items: ChatItem[],
      initialLocation: ItemLocation,
      options?: { isInitial?: boolean }
    ): Promise<void> => {
      const epoch = ++windowEpochRef.current
      applyWindowSeqRefs(win, items, windowSeqRefs, {
        isInitial: options?.isInitial,
        feedMode
      })

      const isStale = () => !mountedRef.current || windowEpochRef.current !== epoch

      let settle!: () => void
      const pending = new Promise<void>((resolve) => {
        settle = resolve
      })
      const tracked = pending.finally(() => {
        if (replaceInFlightRef.current === tracked) {
          replaceInFlightRef.current = null
        }
      })
      replaceInFlightRef.current = tracked

      // Virtuoso mounts in a later commit than the Provider's effect. When an initial
      // RPC resolves before that mount lands, poll via rAF until listRef attaches (bounded
      // so an error boundary unmounting ChatList settles instead of spinning at 60fps).
      let attachFrames = 0
      const apply = () => {
        if (isStale()) {
          settle()
          return
        }
        const list = listRef.current
        if (!list?.data) {
          if (options?.isInitial && attachFrames++ < MAX_REPLACE_FRAMES) {
            requestAnimationFrame(apply)
          } else {
            settle()
          }
          return
        }
        list.data.replace(items, { initialLocation, purgeItemSizes: true })
        void whenReplaced(listRef, items, isStale).then(settle)
      }
      apply()

      return tracked
    },
    [listRef, windowSeqRefs, feedMode]
  )

  const invalidateWindow = useCallback(() => {
    windowEpochRef.current++
    navigationNonceRef.current++
    snapInFlightRef.current = null
  }, [])

  useEffect(() => {
    oldestSeqRef.current = null
    newestSeqRef.current = null
    dataIncludesTailRef.current = true

    // No channel row yet (#402): no read; the provider remounts when the row resolves.
    if (!channelId) {
      invalidateWindow()
      initialLoadInFlightRef.current = null
      updateHasMoreOlder(false)
      setLoading(false)
      return
    }

    let cancelled = false
    let cancelPostMeasure: (() => void) | null = null
    const nav = ++navigationNonceRef.current
    setLoading(true)

    let loadPromise!: Promise<void>
    loadPromise = (async () => {
      const result = await fetchMessageWindow({
        channelId,
        anchorKind,
        anchorValue,
        beforeLimit: PAGE_LIMIT,
        afterLimit: PAGE_LIMIT,
        feedMode
      })
      if (cancelled) return
      if (!result || navigationNonceRef.current !== nav) {
        setLoading(false)
        return
      }
      const { win, items } = result
      const initialLocation = mediaOnly
        ? tailLocation
        : resolveInitialLocation(win, anchorKind, channelId, items)

      await replaceWindow(win, items, initialLocation, { isInitial: true })
      if (cancelled) return
      setLoading(false)
      if (navigationNonceRef.current !== nav) return

      // Single post-measure pass:
      // 1. For tail anchors, re-issue `scrollToItem('LAST')` after StickyHeader measures so
      //    initial scroll doesn't land ~1 row short, then read the settled scroll location.
      // 2. Seed the read cursor from the bottom-most visible row (`onScroll` doesn't fire on
      //    `data.replace`), schedule any deep-link flash, and notify `onListScrollSettled`.
      const shouldSettleTail = initialLocation === tailLocation
      const hasDeepLinkFlash = !mediaOnly && anchorKind === 'message_id' && Boolean(anchorValue)
      if (
        shouldSettleTail ||
        callbacksRef.current.onInitialVisible ||
        callbacksRef.current.onListScrollSettled ||
        hasDeepLinkFlash
      ) {
        cancelPostMeasure = pollUntilMeasured(
          listRef,
          () => cancelled || navigationNonceRef.current !== nav,
          (loc) => {
            if (shouldSettleTail) {
              listRef.current?.scrollToItem({
                index: 'LAST',
                align: 'end',
                behavior: 'instant'
              })
            }
            const settledLoc = shouldSettleTail
              ? (listRef.current?.getScrollLocation?.() ?? loc)
              : loc
            if (settledLoc && typeof settledLoc.lastVisibleItemIndex === 'number') {
              callbacksRef.current.onInitialVisible?.(settledLoc.lastVisibleItemIndex)
            }
            if (hasDeepLinkFlash && anchorValue) {
              flashScheduler.schedule(
                callbacksRef.current.flash,
                anchorValue,
                MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS
              )
            }
            callbacksRef.current.onListScrollSettled?.()
          }
        )
      }
    })().finally(() => {
      if (initialLoadInFlightRef.current === loadPromise) {
        initialLoadInFlightRef.current = null
      }
    })
    initialLoadInFlightRef.current = loadPromise

    return () => {
      cancelled = true
      invalidateWindow()
      cancelPostMeasure?.()
      if (initialLoadInFlightRef.current === loadPromise) {
        initialLoadInFlightRef.current = null
      }
    }
  }, [
    channelId,
    anchorKind,
    anchorValue,
    listRef,
    feedMode,
    mediaOnly,
    replaceWindow,
    flashScheduler,
    invalidateWindow,
    updateHasMoreOlder
  ])

  useChannelRealtime({
    channelId,
    listRef,
    newestSeqRef,
    dataIncludesTailRef,
    replaceInFlightRef,
    currentUserId,
    currentUsername,
    onBufferedArrival,
    onTailAppend,
    feedMode
  })

  const loadOlder = useCallback(async () => {
    if (
      !channelId ||
      loadingOlderRef.current ||
      !hasMoreOlderRef.current ||
      oldestSeqRef.current == null ||
      replaceInFlightRef.current
    ) {
      return
    }
    const epoch = windowEpochRef.current
    loadingOlderRef.current = true
    setLoadingOlder(true)
    try {
      const result = await fetchMessageWindow({
        channelId,
        anchorKind: 'before_seq',
        anchorValue: String(oldestSeqRef.current),
        beforeLimit: PAGE_LIMIT,
        afterLimit: 0,
        feedMode
      })
      if (!mountedRef.current || windowEpochRef.current !== epoch || !result) return
      const { win, items: olderItems } = result
      const bounds = minMaxSeq(olderItems)
      if (!bounds) {
        updateHasMoreOlder(false)
        return
      }
      // Prepend boundary reconciliation: when the join would produce two
      // adjacent DayItems for the same date, drop the existing leading day
      // before prepending the older batch.
      const lastPrepended = [...olderItems].reverse().find(isMessage)
      const lastPrependedDate = lastPrepended ? lastPrepended.row.created_at?.slice(0, 10) : null
      if (lastPrependedDate) {
        const head = listRef.current?.data.get()[0]
        if (head && isDay(head) && head.date === lastPrependedDate) {
          listRef.current?.data.findAndDelete(
            (i, index) => index === 0 && isDay(i) && i.date === lastPrependedDate
          )
        }
      }
      listRef.current?.data.prepend(olderItems)
      oldestSeqRef.current = bounds.min
      updateHasMoreOlder(Boolean(win.has_more_before))
    } finally {
      loadingOlderRef.current = false
      if (mountedRef.current) setLoadingOlder(false)
    }
  }, [channelId, listRef, feedMode, updateHasMoreOlder])

  // Disarmed once the window includes the tail: from there realtime
  // postgres_changes is the source of new messages and a fetch would loop on
  // empty pages. A short response (< PAGE_LIMIT) is the tail signal that
  // flips dataIncludesTailRef.
  const loadNewer = useCallback(async () => {
    if (!channelId || mediaOnly) return
    if (loadingNewerRef.current) return
    if (dataIncludesTailRef.current) return
    if (newestSeqRef.current == null) return
    if (replaceInFlightRef.current) return
    const epoch = windowEpochRef.current
    loadingNewerRef.current = true
    setLoadingNewer(true)
    try {
      const catchupRpc = feedCatchupRpc(feedMode)
      const { data, error } = await supabaseClient.rpc(catchupRpc, {
        p_channel_id: channelId,
        p_since_seq: newestSeqRef.current,
        p_limit: PAGE_LIMIT
      })
      if (!mountedRef.current || windowEpochRef.current !== epoch) return
      if (error || !Array.isArray(data) || data.length === 0) {
        if (!error) dataIncludesTailRef.current = true
        return
      }
      const rows = data as MessageRow[]
      // Build items with a leading day separator only if the date crosses
      // the boundary with the last currently-loaded message.
      const existing = listRef.current?.data.get() ?? []
      let prevDate: string | null = null
      for (let i = existing.length - 1; i >= 0; i--) {
        const it = existing[i]
        if (isMessage(it)) {
          prevDate = it.row.created_at?.slice(0, 10) ?? null
          break
        }
      }
      const items = buildMessageItems(rows, channelId, { prevDate })
      // `false` (no autoscroll) is required: the default at-bottom callback smooth-scrolls
      // every page. That happens because loadNewer fires inside LOAD_NEWER_PX_THRESHOLD
      // and the post-append snap re-triggers loadNewer. The result is a runaway scroll to
      // tail. Pagination must keep the viewport anchored.
      listRef.current?.data.append(items, false)
      const bounds = minMaxSeq(items)
      if (bounds) {
        newestSeqRef.current = Math.max(newestSeqRef.current ?? 0, bounds.max)
      }
      if (rows.length < PAGE_LIMIT) dataIncludesTailRef.current = true
    } finally {
      loadingNewerRef.current = false
      if (mountedRef.current) setLoadingNewer(false)
    }
  }, [channelId, listRef, feedMode, mediaOnly])

  const snapToPresent = useCallback((): Promise<void> => {
    callbacksRef.current.onSnapToPresent?.()
    if (!channelId) return Promise.resolve()
    if (snapInFlightRef.current) return snapInFlightRef.current

    const nav = ++navigationNonceRef.current
    let snapPromise!: Promise<void>
    snapPromise = (async () => {
      const result = await fetchMessageWindow({
        channelId,
        anchorKind: 'tail',
        beforeLimit: SNAP_TAIL_LIMIT,
        afterLimit: 0,
        feedMode
      })
      if (!mountedRef.current || navigationNonceRef.current !== nav || !result) return
      const { win, items } = result
      await replaceWindow(win, items, tailLocation)
    })().finally(() => {
      if (snapInFlightRef.current === snapPromise) {
        snapInFlightRef.current = null
      }
    })
    snapInFlightRef.current = snapPromise
    return snapPromise
  }, [channelId, feedMode, replaceWindow])

  const scrollToMessage = useCallback(
    async (messageId: string): Promise<void> => {
      if (!channelId) return
      const existingItems = listRef.current?.data.get() ?? []
      const existingIdx = findMessageItemIndex(existingItems, messageId)
      if (existingIdx >= 0) {
        navigationNonceRef.current++
        snapInFlightRef.current = null
        listRef.current?.scrollToItem({ index: existingIdx, align: 'center', behavior: 'smooth' })
        flashScheduler.schedule(
          callbacksRef.current.flash,
          messageId,
          MESSAGE_FLASH_AFTER_SMOOTH_SCROLL_MS
        )
        return
      }

      const nav = ++navigationNonceRef.current
      snapInFlightRef.current = null
      const result = await fetchMessageWindow({
        channelId,
        anchorKind: 'message_id',
        anchorValue: messageId,
        beforeLimit: PAGE_LIMIT,
        afterLimit: PAGE_LIMIT,
        feedMode
      })
      if (!mountedRef.current || navigationNonceRef.current !== nav || !result) return

      const { win, items: windowItems } = result
      const targetIdx = findMessageItemIndex(windowItems, messageId)
      const initialLocation: ItemLocation =
        targetIdx >= 0 ? { index: targetIdx, align: 'center', behavior: 'instant' } : tailLocation
      await replaceWindow(win, windowItems, initialLocation)
      if (!mountedRef.current || navigationNonceRef.current !== nav) return
      flashScheduler.schedule(
        callbacksRef.current.flash,
        messageId,
        MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS
      )
    },
    [channelId, listRef, feedMode, replaceWindow, flashScheduler]
  )

  const send = useCallback(
    async (draft: SendDraft): Promise<SendResult> => {
      if (!canCommentInDocument()) return 'failed'
      const uid = useAuthStore.getState().profile?.id ?? null
      if (!uid) {
        callbacksRef.current.onAuthRequired()
        return 'auth_required'
      }

      // Zero awaits at steady-state tail; otherwise settle any in-flight load/snap/replace
      // and snap to tail before appending so a delayed purge-replace can never drop the row.
      let snapped = false
      for (let i = 0; i < MAX_SEND_SETTLE_ITERATIONS; i++) {
        const inFlight =
          initialLoadInFlightRef.current ?? snapInFlightRef.current ?? replaceInFlightRef.current
        if (inFlight) {
          await inFlight
          if (!mountedRef.current) return 'failed'
          continue
        }
        if (!dataIncludesTailRef.current && !snapped) {
          snapped = true
          await snapToPresent()
          if (!mountedRef.current) return 'failed'
          continue
        }
        break
      }

      // Cancel any in-flight out-of-window scrollToMessage / snapToPresent so it cannot
      // replace the tail window and drop this pending/failed row.
      navigationNonceRef.current++
      snapInFlightRef.current = null

      const clientId = generateClientMessageId()
      const html = draft.html ?? null
      const medias = Array.isArray(draft.medias) ? draft.medias : null
      const userDetails = profileToMessageRowUserDetails(useAuthStore.getState().profile, uid)

      const optimistic = buildOptimisticMessageItem(clientId, channelId, uid, draft, userDetails)

      // Never append an optimistic row into a historical window if snapToPresent failed.
      if (
        dataIncludesTailRef.current &&
        showOptimisticMessageInFeed(feedMode, draft.medias ?? null)
      ) {
        listRef.current?.data.append([optimistic], () => 'smooth')
      }

      const result = await persistChatMessage({
        id: clientId,
        channel_id: channelId,
        user_id: uid,
        content: draft.content,
        html,
        reply_to_message_id: draft.reply_to_message_id ?? null,
        medias,
        type: draft.type ?? null,
        storageVerified: draft.storageVerified
      })

      if (result.ok) {
        trackEvent('send_message')
        if (mountedRef.current && result.duplicate) {
          updateOptimisticStatus(listRef, clientId, 'sent')
        }
        return 'sent'
      }

      if (mountedRef.current) {
        updateOptimisticStatus(listRef, clientId, 'failed', result.error)
      }
      return 'failed'
    },
    [channelId, listRef, snapToPresent, feedMode]
  )

  const retry = useCallback(
    async (clientId: string) => {
      if (!canCommentInDocument()) return
      const uid = useAuthStore.getState().profile?.id ?? null
      if (!uid) {
        callbacksRef.current.onAuthRequired()
        return
      }
      const items = listRef.current?.data.get() ?? []
      const target = items.find((i): i is MessageItem => isMessage(i) && i.client_id === clientId)
      if (!target) return
      updateOptimisticStatus(listRef, clientId, 'pending')
      const { row } = target
      const result = await retryChatMessage(
        {
          id: clientId,
          channel_id: channelId,
          content: row.content ?? '',
          html: row.html ?? null,
          reply_to_message_id: row.reply_to_message_id ?? null,
          medias: row.medias ?? null,
          type: row.type ?? null
        },
        uid
      )
      if (!mountedRef.current) return
      updateOptimisticStatus(
        listRef,
        clientId,
        result.ok ? 'sent' : 'failed',
        result.ok ? undefined : result.error
      )
    },
    [channelId, listRef]
  )

  return {
    loading,
    loadingOlder,
    hasMoreOlder,
    loadOlder,
    loadingNewer,
    loadNewer,
    oldestSeqRef,
    newestSeqRef,
    dataIncludesTailRef,
    snapToPresent,
    scrollToMessage,
    send,
    retry
  }
}
