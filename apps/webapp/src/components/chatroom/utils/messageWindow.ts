import type { ChatItem, MessageItem, MessageRow } from '@components/chatroom/types/chat-items'
import { isMessage } from '@components/chatroom/types/chat-items'
import type { Json } from '@types'
import type { MutableRefObject } from 'react'

import { type ChannelFeedMode, isMediaOnlyFeedMode } from './channelFeedProjection'

export type AnchorKind = 'tail' | 'first_unread' | 'message_id'

export type MessageWindow = {
  rows: MessageRow[]
  anchor_seq: number | null
  has_more_before: boolean
  has_more_after: boolean
}

export type MessageWindowRefs = {
  oldestSeqRef: MutableRefObject<number | null>
  newestSeqRef: MutableRefObject<number | null>
  dataIncludesTailRef: MutableRefObject<boolean>
  setHasMoreOlder: (value: boolean) => void
}

export type ApplyWindowSeqOptions = {
  isInitial?: boolean
  feedMode?: ChannelFeedMode
}

export function findMessageItemIndex(items: ChatItem[], messageId: string): number {
  return items.findIndex((item) => isMessage(item) && item.id === messageId)
}

export const parseWindow = (data: Json): MessageWindow => {
  const obj = (data ?? {}) as {
    rows?: MessageRow[]
    anchor_seq?: number | null
    has_more_before?: boolean
    has_more_after?: boolean
  }
  return {
    rows: obj.rows ?? [],
    anchor_seq: obj.anchor_seq ?? null,
    has_more_before: Boolean(obj.has_more_before),
    has_more_after: Boolean(obj.has_more_after)
  }
}

export const toSentMessageItem = (row: MessageRow): MessageItem => ({
  kind: 'message',
  id: row.id,
  client_id: row.client_id ?? null,
  seq: row.seq,
  status: 'sent',
  row
})

export function minMaxSeq(items: readonly ChatItem[]): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  for (const item of items) {
    if (!isMessage(item) || item.seq == null) continue
    if (item.seq < min) min = item.seq
    if (item.seq > max) max = item.seq
  }
  return min <= max ? { min, max } : null
}

export function buildMessageItems(
  rows: readonly MessageRow[],
  channelId: string,
  options?: { prevDate?: string | null; insertUnreadAt?: number | null }
): ChatItem[] {
  const items: ChatItem[] = []
  let prevDate = options?.prevDate ?? null
  const insertUnreadAt = options?.insertUnreadAt ?? null
  let insertedUnread = false

  for (const row of rows) {
    const date = (row.created_at ?? '').slice(0, 10)
    if (date && date !== prevDate) {
      items.push({ kind: 'day', id: `day-${date}-${channelId}`, date })
      prevDate = date
    }
    if (insertUnreadAt != null && row.seq === insertUnreadAt && !insertedUnread) {
      items.push({ kind: 'unread', id: `unread-${channelId}` })
      insertedUnread = true
    }
    items.push(toSentMessageItem(row))
  }
  return items
}

export const buildItemsFromWindow = (
  win: MessageWindow,
  channelId: string,
  anchorKind: AnchorKind
): ChatItem[] =>
  buildMessageItems(win.rows, channelId, {
    insertUnreadAt: anchorKind === 'first_unread' ? win.anchor_seq : null
  })

/** After initial load or jump/scroll `data.replace`, keep pagination + read-cursor refs aligned with the window. */
export function applyWindowSeqRefs(
  win: MessageWindow,
  items: ChatItem[],
  refs: MessageWindowRefs,
  options?: ApplyWindowSeqOptions
) {
  const bounds = minMaxSeq(items)
  if (bounds) {
    refs.oldestSeqRef.current = bounds.min
    refs.newestSeqRef.current = bounds.max
  } else if (options?.isInitial) {
    refs.oldestSeqRef.current = null
    // 0, not null: null means "window not loaded", and the realtime drain waits on it.
    // With null, the first echo in an empty chat never merged, so the send stayed pending.
    refs.newestSeqRef.current = 0
  }
  const feedMode = options?.feedMode ?? 'all'
  refs.dataIncludesTailRef.current = isMediaOnlyFeedMode(feedMode) ? true : !win.has_more_after
  refs.setHasMoreOlder(Boolean(win.has_more_before))
}
