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
import { useChatStore, useStore } from '@stores'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { captureMessageOnce } from '@utils/observability'
import { supabaseClient } from '@utils/supabase'
import { enqueueRealtimeTopicOp, privateTopicHub } from '@utils/supabase/subscribePrivateTopic'
import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'
import { useCallback, useEffect, useRef } from 'react'

export type BufferedArrival = { count: number; hasMention: boolean }

// Once per topic+status: the subscribe callback re-fires on every reconnect
// attempt, which would flood identical events.
const captureRealtimeIssueOnce = (topic: string, status: string, channelId: string) =>
  captureMessageOnce(`${topic}:${status}`, `realtime:${status} (${topic})`, {
    level: 'error',
    tags: { surface: 'realtime', status, channelId }
  })

// postgres_changes payloads omit RPC-computed columns (user_details,
// is_bookmarked, bookmark_id). Use `user_details` presence as the
// discriminator: hydrated → authoritative; raw → graft existing. Both
// merge sites call this so the chatroom CLAUDE.md §Chatroom Realtime lockstep rule is enforced.
const mergeRowPreservingComputedColumns = (
  incoming: MessageRow,
  existing: MessageRow
): MessageRow => {
  if (incoming.user_details != null) return incoming
  return {
    ...incoming,
    user_details: existing.user_details ?? null,
    is_bookmarked: existing.is_bookmarked,
    bookmark_id: existing.bookmark_id
  }
}

const toSentMessageItem = (row: MessageRow): MessageItem => ({
  kind: 'message',
  id: row.id,
  client_id: row.client_id,
  seq: row.seq,
  status: 'sent',
  row
})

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
  currentUserId,
  currentUsername,
  onBufferedArrival,
  onTailAppend,
  feedMode = 'all'
}: ChannelRealtimeArgs) => {
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))
  const feedModeRef = useRef(feedMode)
  feedModeRef.current = feedMode
  const onTailAppendRef = useRef(onTailAppend)
  onTailAppendRef.current = onTailAppend
  const currentUsernameRef = useRef(currentUsername)
  currentUsernameRef.current = currentUsername
  const arrivalBufferRef = useRef<Map<string, MessageItem>>(new Map())
  const updateBufferRef = useRef<Map<string, MessageItem>>(new Map())
  const deleteBufferRef = useRef<Set<string>>(new Set())
  const detachedBufferRef = useRef<MessageItem[]>([])
  const flushScheduledRef = useRef(false)
  const mountedRef = useRef(true)
  const pendingRafRef = useRef<number | null>(null)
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
        .sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity))
        .filter((item) => messageItemVisibleInFeed(item, feedModeRef.current))

      const includeTail = dataIncludesTailRef.current
      const arrivalsById = new Map<string, MessageItem>()
      if (includeTail) {
        for (const item of sorted) arrivalsById.set(item.id, item)
      }

      const mergedArrivalIds = new Set<string>()
      if (updatesById.size > 0 || arrivalsById.size > 0) {
        listData.map((i) => {
          if (!isMessage(i)) return i
          let next = i
          const update = updatesById.get(i.id)
          if (update) {
            next = { ...update, row: mergeRowPreservingComputedColumns(update.row, next.row) }
          }
          const arrival = arrivalsById.get(i.id)
          if (arrival) {
            mergedArrivalIds.add(i.id)
            next = { ...arrival, row: mergeRowPreservingComputedColumns(arrival.row, next.row) }
          }
          return next
        })
      }

      if (includeTail) {
        const unmerged = sorted.filter((item) => !mergedArrivalIds.has(item.id))
        if (unmerged.length > 0) {
          // Pending-block fence: own optimistic sends sit at the tail as `pending`
          // until their echo merges in place. Insert peer arrivals before the first pending item.
          const pendingIdx = listData.findIndex(
            (i: ChatItem) => isMessage(i) && i.status === 'pending'
          )
          if (pendingIdx >= 0) {
            listData.insert(unmerged, pendingIdx)
          } else {
            // Always defer to `atBottom`: the optimistic append in useSendMessage
            // already moved the viewport when needed. An own-echo arriving while
            // scrolled up must not pull the reader back down.
            listData.append(unmerged, ({ atBottom }) => (atBottom ? 'smooth' : false))
          }
        }

        let maxAppendedSentSeq = 0
        for (const item of sorted) {
          if (typeof item.seq === 'number') {
            newestSeqRef.current = Math.max(newestSeqRef.current ?? 0, item.seq)
            if (item.status === 'sent') {
              maxAppendedSentSeq = Math.max(maxAppendedSentSeq, item.seq)
            }
          }
        }
        if (maxAppendedSentSeq > 0) {
          onTailAppendRef.current?.(maxAppendedSentSeq)
        }
      } else if (detached.length > 0) {
        const username = currentUsernameRef.current
        const tag = username ? `@${username}` : null
        const hasMention = tag
          ? detached.some((m) => typeof m.row.content === 'string' && m.row.content.includes(tag))
          : false
        onBufferedArrival({ count: detached.length, hasMention })
      }
    }
    pendingRafRef.current = requestAnimationFrame(drain)
  }, [listRef, newestSeqRef, dataIncludesTailRef, onBufferedArrival])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (pendingRafRef.current != null) {
        cancelAnimationFrame(pendingRafRef.current)
        pendingRafRef.current = null
      }
      flushScheduledRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!channelId || accessRemoved) return

    const arrivalBuffer = arrivalBufferRef.current
    const updateBuffer = updateBufferRef.current
    const deleteBuffer = deleteBufferRef.current
    const publicTopic = `chatroom:${channelId}`
    let active = true
    let catchUpInFlight = false
    let publicChannel: RealtimeChannel | null = null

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
      // Wait for the initial fetch_message_window to set newestSeqRef. A fast SUBSCRIBED
      // on a slow fetch would fall through with `since=0`. That fall-through pulls the whole
      // channel history into arrivalBuffer and piles it at the tail after data.replace.
      // The wait is bounded so a stalled fetch can't hang here.
      let waitAttempts = 0
      while (newestSeqRef.current == null && active && waitAttempts < 100) {
        await new Promise((r) => setTimeout(r, 50))
        waitAttempts++
      }
      if (!active || newestSeqRef.current == null) return
      // Page until a short response: `fetch_messages_since` truncates at
      // p_limit, so one call drops the middle of a long gap; MAX_PAGES bounds
      // a runaway. `sinceLocal` stays local — on mid-channel mounts these rows
      // go to detachedBuffer, so bumping newestSeqRef would disarm loadNewer.
      const CATCHUP_PAGE = 100
      const MAX_PAGES = 20
      let sinceLocal = newestSeqRef.current
      for (let page = 0; page < MAX_PAGES; page++) {
        if (!active) return
        const catchupRpc = feedCatchupRpc(feedModeRef.current)
        const { data, error } = await supabaseClient.rpc(catchupRpc, {
          p_channel_id: channelId,
          p_since_seq: sinceLocal,
          p_limit: CATCHUP_PAGE
        })
        if (!active || error || !data || !Array.isArray(data) || data.length === 0) return
        for (const row of data) {
          if (!shouldIncludeMessageInFeed(row, feedModeRef.current)) continue
          const item = toSentMessageItem(row)
          arrivalBufferRef.current.set(row.id, item)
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

    enqueueRealtimeTopicOp(publicTopic, async ({ removeLeftover }) => {
      if (!active) return
      await removeLeftover()
      if (!active) return

      const ch = supabaseClient
        .channel(publicTopic)
        .on<MessageRow>(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'messages',
            filter: `channel_id=eq.${channelId}`
          },
          (payload) => {
            if (!active) return
            const row = payload.new
            if (!shouldIncludeMessageInFeed(row, feedModeRef.current)) return
            const item = toSentMessageItem(row)
            arrivalBufferRef.current.set(row.id, item)
            if (!dataIncludesTailRef.current) detachedBufferRef.current.push(item)
            // newestSeqRef is intentionally NOT bumped here: it tracks the LIST's max seq
            // as loadNewer's `since` cursor. Arrivals routed to detachedBuffer on a
            // mid-channel mount must not race ahead and disarm that cursor. Drain updates
            // the ref when items actually enter the list.
            scheduleFlush()
          }
        )
        .on<MessageRow>(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'messages',
            filter: `channel_id=eq.${channelId}`
          },
          (payload) => {
            if (!active) return
            const row = payload.new
            if (row.deleted_at) deleteBufferRef.current.add(row.id)
            else if (!messageHasMedia(row) && isMediaOnlyFeedMode(feedModeRef.current)) {
              deleteBufferRef.current.add(row.id)
            } else {
              updateBufferRef.current.set(row.id, toSentMessageItem(row))
            }
            scheduleFlush()
          }
        )
        .on(
          'broadcast',
          { event: 'message:deleted' },
          ({ payload }: { payload: { id?: string } }) => {
            if (!active) return
            // Anon viewers never get the postgres_changes UPDATE that flips
            // `deleted_at` (anon SELECT policy filters it out), so the trigger
            // `handle_message_soft_delete` broadcasts instead. Authed members
            // may get both; deleteBufferRef is a Set, so it stays idempotent.
            if (payload?.id) {
              deleteBufferRef.current.add(payload.id)
              scheduleFlush()
            }
          }
        )

      publicChannel = ch
      ch.subscribe((status) => {
        if (!active || publicChannel !== ch) return
        if (status === 'SUBSCRIBED') void catchUp()
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          captureRealtimeIssueOnce(publicTopic, status, channelId)
        }
      })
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
      window.removeEventListener('online', onOnline)
      window.removeEventListener('focus', onFocus)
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
      const chToRemove = publicChannel
      publicChannel = null
      enqueueRealtimeTopicOp(publicTopic, async () => {
        if (chToRemove) await supabaseClient.removeChannel(chToRemove)
      })
    }
  }, [
    channelId,
    accessRemoved,
    listRef,
    newestSeqRef,
    dataIncludesTailRef,
    currentUserId,
    scheduleFlush
  ])
}
