import { fetchChannelInitialData } from '@api'
import type { ChatItem, MessageItem, MessageRow } from '@components/chatroom/types/chat-items'
import { isMessage } from '@components/chatroom/types/chat-items'
import {
  type ChannelFeedMode,
  feedCatchupRpc,
  isMediaOnlyFeedMode,
  messageHasMedia,
  messageItemVisibleInFeed,
  shouldIncludeMessageInFeed
} from '@components/chatroom/utils/channelFeedProjection'
import { toSentMessageItem } from '@components/chatroom/utils/messageWindow'
import { useChatStore } from '@stores'
import { captureMessageOnce } from '@utils/observability'
import { supabaseClient } from '@utils/supabase'
import { privateTopicHub } from '@utils/supabase/subscribePrivateTopic'
import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'
import { useCallback, useEffect, useRef } from 'react'

import { publicTopicHub } from './publicTopicHub'

export type BufferedArrival = { count: number; hasMention: boolean }

// Once per topic+status: the subscribe callback re-fires on every reconnect
// attempt, which would flood identical events.
const captureRealtimeIssueOnce = (topic: string, status: string, channelId: string) =>
  captureMessageOnce(`${topic}:${status}`, `realtime:${status} (${topic})`, {
    level: 'error',
    tags: { surface: 'realtime', status, channelId }
  })

type RowSource = 'rpc' | 'realtime'
type BufferedArrivalEntry = { item: MessageItem; source: RowSource }

// postgres_changes payloads omit RPC-computed columns (user_details,
// is_bookmarked, bookmark_id, app_brand). Discriminate explicitly by row source:
// RPC catch-up rows are authoritative (even when user_details is null for deleted
// authors or system rows); raw realtime rows graft computed columns from existing.
const mergeRowPreservingComputedColumns = (
  incoming: MessageRow,
  existing: MessageRow,
  source: RowSource
): MessageRow => {
  if (source === 'rpc') return incoming
  return {
    ...incoming,
    user_details: existing.user_details ?? null,
    is_bookmarked: existing.is_bookmarked,
    bookmark_id: existing.bookmark_id,
    app_brand: existing.app_brand
  }
}

const parseReadAdvancedPayload = (msg: unknown): { user_id: string; seq: number } | null => {
  if (!msg || typeof msg !== 'object' || !('payload' in msg)) return null
  const payload = msg.payload
  if (!payload || typeof payload !== 'object') return null
  const userId = 'user_id' in payload ? payload.user_id : undefined
  const seq = 'seq' in payload ? payload.seq : undefined
  return typeof userId === 'string' && userId && typeof seq === 'number'
    ? { user_id: userId, seq }
    : null
}

export type ChannelRealtimeArgs = {
  channelId: string
  listRef: React.MutableRefObject<VirtuosoMessageListMethods<ChatItem, unknown> | null>
  newestSeqRef: React.MutableRefObject<number | null>
  dataIncludesTailRef: React.MutableRefObject<boolean>
  /** While a purge-replace is landing in Virtuoso, drain defers behind this promise. */
  replaceInFlightRef?: React.MutableRefObject<Promise<void> | null>
  currentUserId: string | null
  currentUsername: string | null
  onBufferedArrival: (delta: BufferedArrival) => void
  onTailAppend?: (maxSeq: number) => void
  feedMode?: ChannelFeedMode
}

export const useChannelRealtime = ({
  channelId,
  listRef,
  newestSeqRef,
  dataIncludesTailRef,
  replaceInFlightRef,
  currentUserId,
  currentUsername,
  onBufferedArrival,
  onTailAppend,
  feedMode = 'all'
}: ChannelRealtimeArgs) => {
  const feedModeRef = useRef(feedMode)
  feedModeRef.current = feedMode
  const onBufferedArrivalRef = useRef(onBufferedArrival)
  onBufferedArrivalRef.current = onBufferedArrival
  const onTailAppendRef = useRef(onTailAppend)
  onTailAppendRef.current = onTailAppend
  const currentUsernameRef = useRef(currentUsername)
  currentUsernameRef.current = currentUsername
  const arrivalBufferRef = useRef<Map<string, BufferedArrivalEntry>>(new Map())
  const updateBufferRef = useRef<Map<string, MessageItem>>(new Map())
  const deleteBufferRef = useRef<Set<string>>(new Set())
  const detachedBufferRef = useRef<MessageItem[]>([])
  const flushScheduledRef = useRef(false)
  const mountedRef = useRef(false)
  const pendingRafRef = useRef<number | null>(null)
  const waitingReplaceRef = useRef<Promise<void> | null>(null)
  // Upper bound on Virtuoso mount-wait. At 60fps this is ~5s, well past any realistic
  // measure delay. Past that limit the rAF poll would spin on a permanently-empty handle,
  // so dropping the poll is safe. The handle stays empty when an error boundary trips,
  // the route flips, or the mobile tab is backgrounded.
  const MAX_DRAIN_ATTEMPTS = 300

  const scheduleFlush = useCallback(() => {
    if (flushScheduledRef.current) return
    flushScheduledRef.current = true
    // Virtuoso's imperative handle may not be attached yet when the catchup
    // RPC resolves on initial mount. Without this poll, the SUBSCRIBED→
    // fetch_messages_since→scheduleFlush→data.append chain runs against a
    // null `listRef.current` and every row is silently dropped via `?.`.
    // Also gates on initial fetch_message_window setting newestSeqRef so arrivals
    // don't land after data.replace in reversed order.
    let attempts = 0
    const drain = () => {
      pendingRafRef.current = null
      if (!mountedRef.current) {
        flushScheduledRef.current = false
        return
      }
      // Pause behind an in-flight purge-replace so arrivals aren't dropped by the
      // delayed Virtuoso landing and background tabs don't burn MAX_DRAIN_ATTEMPTS.
      const inFlightReplace = replaceInFlightRef?.current
      if (inFlightReplace) {
        flushScheduledRef.current = false
        if (waitingReplaceRef.current !== inFlightReplace) {
          waitingReplaceRef.current = inFlightReplace
          const resume = () => {
            if (waitingReplaceRef.current !== inFlightReplace) return
            waitingReplaceRef.current = null
            if (mountedRef.current) scheduleFlush()
          }
          void inFlightReplace.then(resume, resume)
        }
        return
      }
      const listData = listRef.current?.data
      if (!listData || newestSeqRef.current == null) {
        if (++attempts >= MAX_DRAIN_ATTEMPTS) {
          flushScheduledRef.current = false
          return
        }
        pendingRafRef.current = requestAnimationFrame(drain)
        return
      }
      flushScheduledRef.current = false
      const arrivals = [...arrivalBufferRef.current.values()]
      const updates = [...updateBufferRef.current.values()]
      const idsToDelete = new Set(deleteBufferRef.current)
      const detached = detachedBufferRef.current
      arrivalBufferRef.current.clear()
      updateBufferRef.current.clear()
      deleteBufferRef.current.clear()
      detachedBufferRef.current = []

      const updatesById = new Map<string, MessageItem>()
      for (const item of updates) {
        if (!messageItemVisibleInFeed(item, feedModeRef.current)) {
          idsToDelete.add(item.id)
        } else {
          updatesById.set(item.id, item)
        }
      }
      for (const id of idsToDelete) {
        listData.findAndDelete((i: ChatItem) => isMessage(i) && i.id === id)
      }

      const sorted = arrivals
        .filter(
          ({ item }) =>
            !idsToDelete.has(item.id) && messageItemVisibleInFeed(item, feedModeRef.current)
        )
        .sort((a, b) => (a.item.seq ?? Infinity) - (b.item.seq ?? Infinity))

      const includeTail = dataIncludesTailRef.current
      const arrivalsById = new Map<string, BufferedArrivalEntry>()
      if (includeTail) {
        for (const entry of sorted) arrivalsById.set(entry.item.id, entry)
      }

      const mergedArrivalIds = new Set<string>()
      if (updatesById.size > 0 || arrivalsById.size > 0) {
        listData.map((i) => {
          if (!isMessage(i)) return i
          let next = i
          const update = updatesById.get(i.id)
          if (update) {
            next = {
              ...update,
              row: mergeRowPreservingComputedColumns(update.row, next.row, 'realtime')
            }
          }
          const arrival = arrivalsById.get(i.id)
          if (arrival) {
            mergedArrivalIds.add(i.id)
            next = {
              ...arrival.item,
              row: mergeRowPreservingComputedColumns(arrival.item.row, next.row, arrival.source)
            }
          }
          return next
        })
      }

      if (includeTail) {
        const unmerged = sorted
          .filter(({ item }) => !mergedArrivalIds.has(item.id))
          .map(({ item }) => item)
        if (unmerged.length > 0) {
          // Pending-block fence: own optimistic sends sit at the tail as `pending`
          // until their echo merges in place. Insert peer arrivals before the first pending item.
          const pendingIdx = listData.findIndex(
            (i: ChatItem) => isMessage(i) && i.status === 'pending'
          )
          if (pendingIdx >= 0) {
            listData.insert(unmerged, pendingIdx)
          } else {
            // Always defer to `atBottom`: the optimistic append in useChannelStream
            // already moved the viewport when needed. An own-echo arriving while
            // scrolled up must not pull the reader back down.
            listData.append(unmerged, ({ atBottom }) => (atBottom ? 'smooth' : false))
          }
        }

        let maxAppendedSentSeq = 0
        for (const { item } of sorted) {
          if (typeof item.seq === 'number') {
            newestSeqRef.current = Math.max(newestSeqRef.current ?? 0, item.seq)
            maxAppendedSentSeq = Math.max(maxAppendedSentSeq, item.seq)
          }
        }
        if (maxAppendedSentSeq > 0) {
          onTailAppendRef.current?.(maxAppendedSentSeq)
        }
      } else {
        const liveDetached = detached.filter((m) => !idsToDelete.has(m.id))
        if (liveDetached.length > 0) {
          const username = currentUsernameRef.current
          const tag = username ? `@${username}` : null
          const hasMention = tag
            ? liveDetached.some(
                (m) => typeof m.row.content === 'string' && m.row.content.includes(tag)
              )
            : false
          onBufferedArrivalRef.current({ count: liveDetached.length, hasMention })
        }
      }
    }
    pendingRafRef.current = requestAnimationFrame(drain)
  }, [listRef, newestSeqRef, dataIncludesTailRef, replaceInFlightRef])

  useEffect(() => {
    if (!channelId) return
    mountedRef.current = true

    const arrivalBuffer = arrivalBufferRef.current
    const updateBuffer = updateBufferRef.current
    const deleteBuffer = deleteBufferRef.current
    const publicTopic = `chatroom:${channelId}`
    let active = true
    let catchUpInFlight = false

    // Re-seed peer_max_read_seq after a reconnect: a dropped `read:advanced`
    // would otherwise leave sender-side check-marks stuck until reload.
    const refetchPeerSeq = async () => {
      if (!active || !currentUserId) return
      const { data, error } = await fetchChannelInitialData({
        input_channel_id: channelId,
        message_limit: 0
      })
      if (!active || error || !data) return
      const seq = data.peer_max_read_seq
      if (typeof seq === 'number' && seq > 0) {
        useChatStore.getState().setPeerReadSeq(channelId, seq)
      }
    }

    const catchUpInner = async () => {
      // Historical windows never append realtime tail rows; skip the 20-page catchup RPC storm
      // on focus/online when scrolled back in history (loadNewer / snapToPresent own resync).
      if (!dataIncludesTailRef.current) return
      // Wait for the initial fetch_message_window to set newestSeqRef. A fast SUBSCRIBED
      // on a slow fetch would fall through with `since=0`. That fall-through pulls the whole
      // channel history into arrivalBuffer and piles it at the tail after data.replace.
      // The wait is bounded so a stalled fetch can't hang here.
      let waitAttempts = 0
      while (newestSeqRef.current == null && active && waitAttempts < 100) {
        await new Promise((r) => setTimeout(r, 50))
        waitAttempts++
      }
      if (!active || newestSeqRef.current == null || !dataIncludesTailRef.current) return
      // Page until a short response: `fetch_messages_since` truncates at
      // p_limit, so one call drops the middle of a long gap; MAX_PAGES bounds
      // a runaway.
      const CATCHUP_PAGE = 100
      const MAX_PAGES = 20
      let sinceLocal = newestSeqRef.current
      for (let page = 0; page < MAX_PAGES; page++) {
        if (!active || !dataIncludesTailRef.current) return
        const catchupRpc = feedCatchupRpc(feedModeRef.current)
        const { data, error } = await supabaseClient.rpc(catchupRpc, {
          p_channel_id: channelId,
          p_since_seq: sinceLocal,
          p_limit: CATCHUP_PAGE
        })
        if (!active || error || !Array.isArray(data) || data.length === 0) return
        for (const row of data as unknown as MessageRow[]) {
          if (!shouldIncludeMessageInFeed(row, feedModeRef.current)) continue
          const item = toSentMessageItem(row)
          arrivalBufferRef.current.set(row.id, { item, source: 'rpc' })
          // Intentionally NOT pushed to detachedBufferRef: these rows are
          // paginated out, not session arrivals, and counting them inflates
          // the JumpToPresent chip with phantom unreads. Genuine "new while
          // reading" still flows via the postgres_changes INSERT below.
          if (typeof row.seq === 'number' && row.seq > sinceLocal) sinceLocal = row.seq
        }
        scheduleFlush()
        if (data.length < CATCHUP_PAGE) return
      }

      console.warn(
        '[chatroom] fetch_messages_since catchup exceeded MAX_PAGES; remaining gap will surface on next snap-to-present'
      )
    }

    const catchUp = async () => {
      // Reentrancy guard: rapid focus/online flapping can stack catchUp
      // chains (each up to 20 pages x 100 rows). Short-circuit if a prior
      // drain hasn't returned yet.
      if (!active || catchUpInFlight) return
      catchUpInFlight = true
      try {
        await catchUpInner()
      } finally {
        catchUpInFlight = false
      }
    }

    const unsubscribePublicTopic = publicTopicHub.subscribe(channelId, {
      onInsert: (raw) => {
        if (!active) return
        const row = raw as unknown as MessageRow
        if (!shouldIncludeMessageInFeed(row, feedModeRef.current)) return
        const item = toSentMessageItem(row)
        const existingBuffered = arrivalBufferRef.current.get(row.id)
        if (existingBuffered?.source !== 'rpc') {
          arrivalBufferRef.current.set(row.id, { item, source: 'realtime' })
        }
        if (!dataIncludesTailRef.current) detachedBufferRef.current.push(item)
        scheduleFlush()
      },
      onUpdate: (raw) => {
        if (!active) return
        const row = raw as unknown as MessageRow
        if (row.deleted_at) deleteBufferRef.current.add(row.id)
        else if (!messageHasMedia(row) && isMediaOnlyFeedMode(feedModeRef.current)) {
          deleteBufferRef.current.add(row.id)
        } else {
          updateBufferRef.current.set(row.id, toSentMessageItem(row))
        }
        scheduleFlush()
      },
      onDeletedBroadcast: (id) => {
        if (!active) return
        deleteBufferRef.current.add(id)
        scheduleFlush()
      },
      onStatus: (status) => {
        if (!active) return
        if (status === 'SUBSCRIBED') void catchUp()
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          captureRealtimeIssueOnce(publicTopic, status, channelId)
        }
      }
    })

    // Private topic gated by `chatroom_read_topic_access` on
    // realtime.messages (members only). Split from `chatroom:{id}`
    // so postgres_changes can stay on the public topic for anon
    // PUBLIC-channel readers. Routed through `privateTopicHub` for
    // per-topic serialization, StrictMode ref-counting, and reconnect catch-up.
    let hadReadTopicDisconnect = false
    const unsubscribeReadTopic = currentUserId
      ? privateTopicHub.subscribe(`chatroom-read:${channelId}`, {
          events: {
            'read:advanced': (msg) => {
              if (!active) return
              const payload = parseReadAdvancedPayload(msg)
              if (!payload || payload.user_id === currentUserId) return
              useChatStore.getState().setPeerReadSeq(channelId, payload.seq)
            }
          },
          onStatus: (status) => {
            if (!active) return
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              hadReadTopicDisconnect = true
              if (status !== 'CLOSED') {
                captureRealtimeIssueOnce(`chatroom-read:${channelId}`, status, channelId)
              }
            } else if (status === 'SUBSCRIBED' && hadReadTopicDisconnect) {
              hadReadTopicDisconnect = false
              void refetchPeerSeq()
            }
          }
        })
      : null

    const onOnline = () => {
      void refetchPeerSeq()
      void catchUp()
    }
    const onFocus = () => catchUp()
    window.addEventListener('online', onOnline)
    window.addEventListener('focus', onFocus)

    return () => {
      active = false
      mountedRef.current = false
      window.removeEventListener('online', onOnline)
      window.removeEventListener('focus', onFocus)
      unsubscribePublicTopic()
      unsubscribeReadTopic?.()
      arrivalBuffer.clear()
      updateBuffer.clear()
      deleteBuffer.clear()
      detachedBufferRef.current = []
      if (pendingRafRef.current != null) {
        cancelAnimationFrame(pendingRafRef.current)
        pendingRafRef.current = null
      }
      flushScheduledRef.current = false
      waitingReplaceRef.current = null
    }
  }, [channelId, listRef, newestSeqRef, dataIncludesTailRef, currentUserId, scheduleFlush])
}
