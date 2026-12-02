import { dbChannelMessageCountsListener, dbChannelsListener } from '@components/chatroom/sync'
import { presenceRoom, supabaseRoom } from '@services/presenceRoom'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'
import { useEffect, useRef, useState } from 'react'

type ChannelMemberRow = {
  channel_id: string
  member_id: string
  unread_message_count?: number | null
}

/** Per-topic promise chain serializing leave (`removeChannel`) and join (`subscribe`). */
const workspaceTopicOps = new Map<string, Promise<void>>()

function enqueueWorkspaceTopicOp(topic: string, op: () => Promise<void>): void {
  const prev = workspaceTopicOps.get(topic) ?? Promise.resolve()
  const next = prev
    .then(op, op)
    .catch((err) => {
      console.error(`[useCatchUserPresences] Topic op failed for ${topic}:`, err)
    })
    .finally(() => {
      if (workspaceTopicOps.get(topic) === next) {
        workspaceTopicOps.delete(topic)
      }
    })
  workspaceTopicOps.set(topic, next)
}

async function removeExistingTopicChannel(topic: string): Promise<void> {
  const leftover = supabaseClient.getChannels().find((c) => c.topic === `realtime:${topic}`)
  if (leftover) {
    await supabaseClient.removeChannel(leftover)
  }
}

export const useCatchUserPresences = (enabled = true) => {
  const profileId = useAuthStore((state) => state.profile?.id)
  const workspaceId = useStore(selectDocumentId)

  const updateChannelRow = useChatStore((state) => state.updateChannelRow)
  const addChannelMember = useChatStore((state) => state.addChannelMember)

  const anonymousSubscription = useRef<RealtimeChannel | null>(null)

  // Bumped on the `online` window event so the subscription effect re-runs
  // and rebuilds the channel after a network drop.
  const [reconnectTick, setReconnectTick] = useState(0)

  useEffect(() => {
    if (!enabled) return

    const handleOnline = () => setReconnectTick((tick) => tick + 1)
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    if (!workspaceId) return

    const topic = `workspace:${workspaceId}`
    let stale = false
    let activeChannel: RealtimeChannel | null = null
    let activeRoom: ReturnType<typeof presenceRoom.connect> | null = null

    const channelMembersHandler = (payload: RealtimePostgresChangesPayload<ChannelMemberRow>) => {
      if (payload.table !== 'channel_members') return
      const row = payload.new as ChannelMemberRow
      if (!row?.channel_id) return
      const store = useChatStore.getState()
      // `member_id=eq.<uid>` receives updates across all pads; ignore channels outside this pad.
      if (!store.channels.has(row.channel_id)) return

      if (!store.channelMembers.has(row.channel_id)) {
        addChannelMember(row.channel_id, { ...row, id: row.member_id })
      }
      // postgres_changes omits unread on unrelated member patches — skip when absent.
      if (typeof row.unread_message_count === 'number') {
        updateChannelRow(row.channel_id, { unread_message_count: row.unread_message_count })
        store.setOptimisticUnread(row.channel_id, row.unread_message_count)
      }
    }

    const removeAnonymousSubscription = async () => {
      const anon = anonymousSubscription.current
      anonymousSubscription.current = null
      if (anon) {
        await supabaseClient.removeChannel(anon)
      }
    }

    const teardown = () => {
      stale = true
      const room = activeRoom
      const channel = activeChannel
      activeRoom = null
      activeChannel = null
      room?.close()

      enqueueWorkspaceTopicOp(topic, async () => {
        await removeAnonymousSubscription()
        if (channel) {
          await supabaseClient.removeChannel(channel)
        }
      })
    }

    if (!profileId) {
      enqueueWorkspaceTopicOp(topic, async () => {
        await removeAnonymousSubscription()
        await removeExistingTopicChannel(topic)
        if (stale) return

        const anonChannel = supabaseClient.channel(topic, {
          config: { broadcast: { self: false } }
        })
        const room = presenceRoom.connect(supabaseRoom(anonChannel), null)
        activeRoom = room
        activeChannel = anonChannel
        anonymousSubscription.current = anonChannel

        anonChannel
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'channel_message_counts',
              filter: `workspace_id=eq.${workspaceId}`
            },
            dbChannelMessageCountsListener
          )
          .subscribe((status) => {
            if (!stale && status === 'SUBSCRIBED') void room.joined()
          })
      })

      return teardown
    }

    enqueueWorkspaceTopicOp(topic, async () => {
      await removeAnonymousSubscription()
      await removeExistingTopicChannel(topic)
      if (stale) return

      const currentProfile = useAuthStore.getState().profile
      if (!currentProfile || currentProfile.id !== profileId) return

      const messageSubscription = supabaseClient
        .channel(topic, {
          config: {
            broadcast: { self: true }
          }
        })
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

      const room = presenceRoom.connect(supabaseRoom(messageSubscription), currentProfile)
      activeRoom = room
      activeChannel = messageSubscription

      messageSubscription.subscribe(async (status) => {
        if (stale || status !== 'SUBSCRIBED') return
        await room.joined()
      })
    })

    window.addEventListener('offline', teardown)

    return () => {
      window.removeEventListener('offline', teardown)
      teardown()
    }
  }, [enabled, profileId, workspaceId, reconnectTick, updateChannelRow, addChannelMember])
}
