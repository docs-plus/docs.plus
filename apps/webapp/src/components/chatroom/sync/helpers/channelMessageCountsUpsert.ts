import { channelUnread } from '@services/channelUnread'
import { useAuthStore } from '@stores'
import type { Database } from '@types'

type TChannelMessageCountsRow = Database['public']['Tables']['channel_message_counts']['Row']

/**
 * Signed-in users get real per-user unreads via `channel_members`, so we only refresh
 * `count.message_count` on channels already hydrated in the store (never inserting
 * headingless stubs per #402, and never writing `unread_message_count` for authed users).
 *
 * Anonymous readers have no `channel_members` rows, so `message_count` doubles as an
 * "activity" hint in `unread_message_count`.
 */
export const channelMessageCountsUpsert = (payload: { new: TChannelMessageCountsRow }) => {
  const channelId = payload.new?.channel_id
  if (!channelId) return

  channelUnread.syncServer({
    kind: 'message-count',
    channelId,
    messageCount: payload.new.message_count,
    isAuthed: Boolean(useAuthStore.getState()?.profile?.id)
  })
}
