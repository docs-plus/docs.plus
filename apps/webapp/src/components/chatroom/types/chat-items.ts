import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { Database } from '@types'

import type { MessageStatus } from '../../../types/message'

/**
 * Author profile joined by chat read RPCs via `internal.hydrated_messages`.
 * Absent on base-table inserts and `postgres_changes` payloads, where
 * `useMessageAuthorDetails` loads the author's public profile.
 */
export type MessageRowUserDetails = {
  id: string
  username: string | null
  fullname: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
}

export type MessageRow = Database['public']['Tables']['messages']['Row'] & {
  user_details?: MessageRowUserDetails | null
  /** Computed per-caller via LEFT JOIN message_bookmarks in the window RPCs.
   *  Absent on postgres_changes payloads: bookmarks live in a separate
   *  per-user table, so a realtime UPDATE on `messages` carries no bookmark
   *  state. `useBookmarkMessageHandler` patches these fields on toggle. */
  is_bookmarked?: boolean | null
  bookmark_id?: number | null
  /** Projected by the 5 chat read RPCs via `message_agent_provenance`; omitted on `postgres_changes`. */
  app_brand?: AiAppProvenanceLabel | null
}

export type MessageItem = {
  kind: 'message'
  id: string
  client_id?: string | null
  seq: number | null
  status: MessageStatus
  row: MessageRow
}

export type DayItem = { kind: 'day'; id: string; date: string }
export type UnreadItem = { kind: 'unread'; id: string }
export type ChatItem = MessageItem | DayItem | UnreadItem

/** Virtuoso calls computeItemKey({ data, index, context }); `data` is the
 *  single item, not the array. Returning `id` keeps DOM keys stable across
 *  reorders/prepends so React reconciles in place. */
export const computeItemKey = ({
  data,
  index
}: {
  data: ChatItem
  index: number
  context: unknown
}) => data?.id ?? index
export const isMessage = (i: ChatItem): i is MessageItem => i.kind === 'message'
export const isDay = (i: ChatItem): i is DayItem => i.kind === 'day'
export const isUnread = (i: ChatItem): i is UnreadItem => i.kind === 'unread'
