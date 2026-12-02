import type { RealtimeChannel } from '@supabase/supabase-js'

import { supabaseClient } from '.'

export type PrivateTopicStatus = 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR'

export type PrivateTopicHandler = (payload: unknown) => void

export interface PrivateTopicSubscriptionOptions {
  events: Record<string, PrivateTopicHandler>
  onStatus?: (status: PrivateTopicStatus, err?: Error) => void
}

type Subscriber = {
  events: Record<string, PrivateTopicHandler>
  onStatus?: (status: PrivateTopicStatus, err?: Error) => void
}

type TopicEntry = {
  subscribers: Set<Subscriber>
  channel: RealtimeChannel | null
  boundEvents: Set<string>
  opChain: Promise<void>
}

const topics = new Map<string, TopicEntry>()

function bindEventIfNeeded(entry: TopicEntry, channel: RealtimeChannel, eventName: string): void {
  if (entry.boundEvents.has(eventName)) return
  entry.boundEvents.add(eventName)
  channel.on('broadcast', { event: eventName }, (data) => {
    for (const subscriber of Array.from(entry.subscribers)) {
      subscriber.events[eventName]?.(data)
    }
  })
}

function bindMissingEvents(entry: TopicEntry, channel: RealtimeChannel): void {
  for (const subscriber of entry.subscribers) {
    for (const eventName of Object.keys(subscriber.events)) {
      bindEventIfNeeded(entry, channel, eventName)
    }
  }
}

function enqueueSubscribe(topic: string, entry: TopicEntry): void {
  entry.opChain = entry.opChain
    .then(async () => {
      if (entry.subscribers.size === 0) return
      if (entry.channel) {
        bindMissingEvents(entry, entry.channel)
        return
      }

      const leftover = supabaseClient.getChannels().find((c) => c.topic === `realtime:${topic}`)
      if (leftover) await supabaseClient.removeChannel(leftover)
      if (entry.subscribers.size === 0) return

      const channel = supabaseClient.channel(topic, { config: { private: true } })
      entry.channel = channel
      entry.boundEvents.clear()
      bindMissingEvents(entry, channel)

      channel.subscribe((status, err) => {
        if (entry.channel !== channel) return
        for (const subscriber of Array.from(entry.subscribers)) {
          subscriber.onStatus?.(status as PrivateTopicStatus, err)
        }
      })
    })
    .catch((err) => {
      console.error(`[privateTopicHub] Failed to subscribe to ${topic}:`, err)
    })
}

function enqueueTeardownIfEmpty(topic: string, entry: TopicEntry): void {
  entry.opChain = entry.opChain
    .then(async () => {
      if (entry.subscribers.size > 0) return
      const channel = entry.channel
      entry.channel = null
      entry.boundEvents.clear()
      if (channel) await supabaseClient.removeChannel(channel)
      // Delete only after removal settles so a concurrent re-subscriber queues onto this opChain.
      if (entry.subscribers.size === 0 && topics.get(topic) === entry) {
        topics.delete(topic)
      }
    })
    .catch((err) => {
      console.error(`[privateTopicHub] Failed to tear down ${topic}:`, err)
    })
}

/**
 * Ref-counted private Realtime topic hub.
 *
 * Multiple consumers sharing one topic (e.g. `notifications:<uid>`, `profile:<uid>`)
 * multiplex onto a single `{ config: { private: true } }` channel. `removeChannel`
 * and `subscribe` serialize per topic, and teardown runs only when the ref-count
 * stays at zero after synchronous remounts (StrictMode / route transitions).
 */
export const privateTopicHub = {
  subscribe(topic: string, options: PrivateTopicSubscriptionOptions): () => void {
    let entry = topics.get(topic)
    if (!entry) {
      entry = {
        subscribers: new Set(),
        channel: null,
        boundEvents: new Set(),
        opChain: Promise.resolve()
      }
      topics.set(topic, entry)
    }

    const subscriber: Subscriber = {
      events: options.events,
      onStatus: options.onStatus
    }
    const wasEmpty = entry.subscribers.size === 0
    entry.subscribers.add(subscriber)

    if (entry.channel) {
      bindMissingEvents(entry, entry.channel)
    } else if (wasEmpty) {
      enqueueSubscribe(topic, entry)
    }

    let active = true
    return () => {
      if (!active) return
      active = false
      const currentEntry = topics.get(topic)
      if (!currentEntry) return
      currentEntry.subscribers.delete(subscriber)
      if (currentEntry.subscribers.size === 0) {
        enqueueTeardownIfEmpty(topic, currentEntry)
      }
    }
  },

  getTopicRefCount(topic: string): number {
    return topics.get(topic)?.subscribers.size ?? 0
  },

  getActiveTopicCount(): number {
    let count = 0
    for (const entry of topics.values()) {
      if (entry.subscribers.size > 0) count++
    }
    return count
  }
}
