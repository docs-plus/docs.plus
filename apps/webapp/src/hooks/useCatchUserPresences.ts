import { dbChannelMessageCountsListener, dbChannelsListener } from '@components/chatroom/sync'
import { channelUnread } from '@services/channelUnread'
import { presenceRoom, supabaseRoom } from '@services/presenceRoom'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'
import { enqueueRealtimeTopicOp } from '@utils/supabase/subscribePrivateTopic'
import { useEffect, useState } from 'react'

type ChannelMemberRow = {
  channel_id: string
  member_id: string
  unread_message_count?: number | null
}

export const useCatchUserPresences = (enabled = true) => {
  const profileId = useAuthStore((state) => state.profile?.id)
  const workspaceId = useStore(selectDocumentId)
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))

  // Bumped on the `online` window event so the subscription effect re-runs
  // and rebuilds the channel after a network drop.
  const [reconnectTick, setReconnectTick] = useState(0)

  useEffect(() => {
    if (!enabled || accessRemoved) return

    const handleOnline = () => setReconnectTick((tick) => tick + 1)
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [enabled, accessRemoved])

  useEffect(() => {
    if (!enabled || accessRemoved) return
    if (!workspaceId) return

    const topic = `workspace:${workspaceId}`
    let stale = false
    let activeChannel: RealtimeChannel | null = null
    let activeRoom: ReturnType<typeof presenceRoom.connect> | null = null

    const channelMembersHandler = (payload: RealtimePostgresChangesPayload<ChannelMemberRow>) => {
      if (payload.table !== 'channel_members') return
      if (!('channel_id' in payload.new) || !payload.new.channel_id) return
      const row = payload.new
      channelUnread.syncServer({
        kind: 'member-unread',
        channelId: row.channel_id,
        memberId: row.member_id,
        unreadCount:
          typeof row.unread_message_count === 'number' ? row.unread_message_count : undefined,
        memberRow: { ...row, id: row.member_id }
      })
    }

    const teardown = () => {
      stale = true
      const room = activeRoom
      const channel = activeChannel
      activeRoom = null
      activeChannel = null
      room?.close()
      if (!channel) return

      enqueueRealtimeTopicOp(topic, async () => {
        await supabaseClient.removeChannel(channel)
      })
    }

    enqueueRealtimeTopicOp(topic, async ({ removeLeftover }) => {
      if (stale) return
      await removeLeftover()
      if (stale) return

      const currentProfile = profileId ? useAuthStore.getState().profile : null
      if (profileId && (!currentProfile || currentProfile.id !== profileId)) return

      const channel = supabaseClient.channel(topic, {
        config: { broadcast: { self: Boolean(profileId) } }
      })

      if (profileId) {
        channel
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'channel_members',
              filter: `member_id=eq.${profileId}`
            },
            channelMembersHandler
          )
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'channels',
              filter: `workspace_id=eq.${workspaceId}`
            },
            dbChannelsListener
          )
      } else {
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'channel_message_counts',
            filter: `workspace_id=eq.${workspaceId}`
          },
          dbChannelMessageCountsListener
        )
      }

      const room = presenceRoom.connect(supabaseRoom(channel), currentProfile)
      activeRoom = room
      activeChannel = channel

      channel.subscribe((status) => {
        if (!stale && status === 'SUBSCRIBED') void room.joined()
      })
    })

    window.addEventListener('offline', teardown)

    return () => {
      window.removeEventListener('offline', teardown)
      teardown()
    }
  }, [enabled, accessRemoved, profileId, workspaceId, reconnectTick])
}
