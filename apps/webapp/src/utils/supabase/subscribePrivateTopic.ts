import type {
  REALTIME_SUBSCRIBE_STATES,
  RealtimeChannel,
  RealtimeChannelOptions
} from '@supabase/supabase-js'

export type PrivateTopicStatus = `${REALTIME_SUBSCRIBE_STATES}`

export type PrivateTopicHandler = (payload: unknown) => void

export interface PrivateTopicSubscriptionOptions {
  events: Record<string, PrivateTopicHandler>
  onStatus?: (status: PrivateTopicStatus, err?: Error) => void
}

export interface RealtimeClientPort {
  getChannels(): RealtimeChannel[]
  removeChannel(channel: RealtimeChannel): Promise<unknown>
  channel(topic: string, opts?: RealtimeChannelOptions): RealtimeChannel
}

export interface PrivateTopicSubscriber {
  subscribe(topic: string, options: PrivateTopicSubscriptionOptions): () => void
  getTopicRefCount(topic: string): number
  getActiveTopicCount(): number
}

export type RealtimeTopicOp = (ctx: { removeLeftover: () => Promise<void> }) => Promise<void>

type Subscriber = {
  events: Record<string, PrivateTopicHandler>
  onStatus?: (status: PrivateTopicStatus, err?: Error) => void
}

type TopicEntry = {
  subscribers: Set<Subscriber>
  channel: RealtimeChannel | null
  boundEvents: Set<string>
}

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

function createHubInternal(
  getClient: () => RealtimeClientPort | Promise<RealtimeClientPort>
): PrivateTopicSubscriber & {
  enqueueTopicOp(topic: string, op: RealtimeTopicOp): void
  disconnectTopics(predicate: (topic: string) => boolean): Promise<void>
} {
  const topics = new Map<string, TopicEntry>()
  const topicOps = new Map<string, Promise<void>>()

  const removeLeftoverFor = async (client: RealtimeClientPort, topic: string): Promise<void> => {
    const leftovers = client.getChannels().filter((c) => c.topic === `realtime:${topic}`)
    for (const leftover of leftovers) {
      await client.removeChannel(leftover)
    }
  }

  const enqueueInternal = (
    topic: string,
    op: (ctx: { client: RealtimeClientPort; removeLeftover: () => Promise<void> }) => Promise<void>
  ): Promise<void> => {
    const prev = topicOps.get(topic) ?? Promise.resolve()
    const run = (): Promise<void> => {
      const maybe = getClient()
      if (maybe instanceof Promise) {
        return maybe.then((client) =>
          op({ client, removeLeftover: () => removeLeftoverFor(client, topic) })
        )
      }
      return op({ client: maybe, removeLeftover: () => removeLeftoverFor(maybe, topic) })
    }
    const next = prev.then(run, run).catch((err) => {
      console.error(`[privateTopicHub] Topic op failed for ${topic}:`, err)
    })
    topicOps.set(topic, next)
    void next.finally(() => {
      if (topicOps.get(topic) === next) {
        topicOps.delete(topic)
      }
    })
    return next
  }

  const enqueueTopicOp = (topic: string, op: RealtimeTopicOp): void => {
    void enqueueInternal(topic, ({ removeLeftover }) => op({ removeLeftover }))
  }

  const enqueueSubscribe = (topic: string, entry: TopicEntry): void => {
    void enqueueInternal(topic, async ({ client, removeLeftover }) => {
      if (entry.subscribers.size === 0) return
      if (entry.channel) {
        bindMissingEvents(entry, entry.channel)
        return
      }

      await removeLeftover()
      if (entry.subscribers.size === 0) return

      const channel = client.channel(topic, { config: { private: true } })
      entry.channel = channel
      entry.boundEvents.clear()
      bindMissingEvents(entry, channel)

      channel.subscribe((status, err) => {
        if (entry.channel !== channel) return
        for (const subscriber of Array.from(entry.subscribers)) {
          subscriber.onStatus?.(status, err)
        }
      })
    })
  }

  const enqueueTeardownIfEmpty = (topic: string, entry: TopicEntry): Promise<void> => {
    return enqueueInternal(topic, async ({ client }) => {
      if (entry.subscribers.size > 0) return
      const channel = entry.channel
      entry.channel = null
      entry.boundEvents.clear()
      if (channel) await client.removeChannel(channel)
      // Delete only after removal settles so a concurrent re-subscriber queues onto this topic.
      if (entry.subscribers.size === 0 && topics.get(topic) === entry) {
        topics.delete(topic)
      }
    })
  }

  const disconnectTopics = async (predicate: (topic: string) => boolean): Promise<void> => {
    const pending: Promise<void>[] = []
    for (const [topic, entry] of Array.from(topics.entries())) {
      if (!predicate(topic)) continue
      entry.subscribers.clear()
      pending.push(enqueueTeardownIfEmpty(topic, entry))
    }
    await Promise.all(pending)
  }

  return {
    subscribe(topic: string, options: PrivateTopicSubscriptionOptions): () => void {
      let entry = topics.get(topic)
      if (!entry) {
        entry = {
          subscribers: new Set(),
          channel: null,
          boundEvents: new Set()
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
          void enqueueTeardownIfEmpty(topic, currentEntry)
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
    },

    enqueueTopicOp,
    disconnectTopics
  }
}

/**
 * Creates a ref-counted private Realtime topic hub paired with a shared per-topic
 * operation queue (`enqueueTopicOp`) backed by the given `RealtimeClientPort`.
 *
 * Multiple consumers sharing one private topic (`notifications:<uid>`, `profile:<uid>`,
 * `chatroom-read:<cid>`) multiplex onto a single `{ config: { private: true } }` channel.
 * Public topics (`workspace:<wid>`, `chatroom:<cid>`) stay outside the private hub so
 * anonymous readers keep working, while sharing `enqueueTopicOp` to serialize teardown
 * and re-subscribe transitions per topic.
 */
export function createPrivateTopicHub(client: RealtimeClientPort): PrivateTopicSubscriber & {
  enqueueTopicOp(topic: string, op: RealtimeTopicOp): void
  disconnectTopics(predicate: (topic: string) => boolean): Promise<void>
} {
  return createHubInternal(() => client)
}

let cachedProdClient: RealtimeClientPort | null = null
let prodClientPromise: Promise<RealtimeClientPort> | null = null
const getProdClient = (): RealtimeClientPort | Promise<RealtimeClientPort> => {
  if (cachedProdClient) return cachedProdClient
  if (!prodClientPromise) {
    prodClientPromise = import('.').then((m) => {
      cachedProdClient = m.supabaseClient
      return m.supabaseClient
    })
  }
  return prodClientPromise
}

const defaultHub = createHubInternal(getProdClient)

export const privateTopicHub: PrivateTopicSubscriber = {
  subscribe: defaultHub.subscribe,
  getTopicRefCount: defaultHub.getTopicRefCount,
  getActiveTopicCount: defaultHub.getActiveTopicCount
}

export function enqueueRealtimeTopicOp(topic: string, op: RealtimeTopicOp): void {
  defaultHub.enqueueTopicOp(topic, op)
}

/** Leave all chatroom and workspace Realtime channels for an evicted document while keeping account topics intact. */
export async function leaveDocumentRealtimeChannels(documentId?: string): Promise<void> {
  await defaultHub.disconnectTopics((topic) => topic.startsWith('chatroom-read:'))
  const client = await Promise.resolve(getProdClient())
  const workspaceTopic = documentId ? `realtime:workspace:${documentId}` : null
  const targets = client.getChannels().filter((ch) => {
    const topic = ch.topic
    return (
      topic.startsWith('realtime:chatroom:') ||
      topic.startsWith('realtime:chatroom-read:') ||
      (workspaceTopic !== null && topic === workspaceTopic)
    )
  })
  await Promise.all(targets.map((ch) => client.removeChannel(ch).catch(() => undefined)))
}
