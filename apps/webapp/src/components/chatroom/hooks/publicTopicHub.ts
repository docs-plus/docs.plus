import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'
import { enqueueRealtimeTopicOp } from '@utils/supabase/subscribePrivateTopic'

export type PublicChannelListener = {
  onInsert: (row: Record<string, unknown>) => void
  onUpdate: (row: Record<string, unknown>) => void
  onDeletedBroadcast: (id: string) => void
  onStatus: (status: string) => void
}

type TopicEntry = {
  topic: string
  channelId: string
  listeners: Set<PublicChannelListener>
  channel: RealtimeChannel | null
  lastStatus: string | null
  disposed: boolean
}

const entries = new Map<string, TopicEntry>()

/**
 * Ref-counted public `chatroom:${channelId}` Realtime topic hub.
 * Prevents duplicate topic subscriptions and unsafe `removeLeftover()` clobbering
 * during cross-surface handoffs (Floating <-> Full Chat / Dock), keeping active
 * Realtime topics strictly bounded (`<= 10` per browser tab).
 */
export const publicTopicHub = {
  subscribe(channelId: string, listener: PublicChannelListener): () => void {
    const topic = `chatroom:${channelId}`
    let entry = entries.get(topic)

    let isNew = false
    if (!entry) {
      isNew = true
      entry = {
        topic,
        channelId,
        listeners: new Set(),
        channel: null,
        lastStatus: null,
        disposed: false
      }
      entries.set(topic, entry)
    }

    entry.listeners.add(listener)

    if (isNew) {
      const currentEntry = entry
      enqueueRealtimeTopicOp(topic, async () => {
        if (currentEntry.disposed || currentEntry.listeners.size === 0) return

        const ch = supabaseClient
          .channel(topic)
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'messages',
              filter: `channel_id=eq.${channelId}`
            },
            (payload) => {
              const row = payload.new as Record<string, unknown>
              currentEntry.listeners.forEach((l) => l.onInsert(row))
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'UPDATE',
              schema: 'public',
              table: 'messages',
              filter: `channel_id=eq.${channelId}`
            },
            (payload) => {
              const row = payload.new as Record<string, unknown>
              currentEntry.listeners.forEach((l) => l.onUpdate(row))
            }
          )
          .on(
            'broadcast',
            { event: 'message:deleted' },
            ({ payload }: { payload: { id?: string } }) => {
              if (!payload?.id) return
              const deletedId = payload.id
              currentEntry.listeners.forEach((l) => l.onDeletedBroadcast(deletedId))
            }
          )

        currentEntry.channel = ch
        ch.subscribe((status) => {
          if (currentEntry.disposed || currentEntry.channel !== ch) return
          currentEntry.lastStatus = status
          currentEntry.listeners.forEach((l) => l.onStatus(status))
        })
      })
    } else if (entry.lastStatus === 'SUBSCRIBED') {
      const existingEntry = entry
      queueMicrotask(() => {
        if (existingEntry.listeners.has(listener)) listener.onStatus('SUBSCRIBED')
      })
    }

    return () => {
      const active = entries.get(topic)
      if (!active) return
      active.listeners.delete(listener)
      if (active.listeners.size > 0) return

      active.disposed = true
      entries.delete(topic)
      const chToRemove = active.channel
      active.channel = null
      enqueueRealtimeTopicOp(topic, async () => {
        if (chToRemove) await supabaseClient.removeChannel(chToRemove)
      })
    }
  },

  activeTopicCount(): number {
    return entries.size
  }
}
