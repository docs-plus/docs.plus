import type { RealtimeChannel, RealtimeChannelOptions } from '@supabase/supabase-js'

import { createPrivateTopicHub, type RealtimeClientPort } from './subscribePrivateTopic'

type FakeChannel = {
  topic: string
  listeners: Map<string, Array<(payload: unknown) => void>>
  statusCb?: (status: string, err?: Error) => void
  on: jest.Mock
  subscribe: jest.Mock
}

function createFakeRealtimeClient() {
  const channels: FakeChannel[] = []
  const removeChannel = jest.fn(async (ch: FakeChannel) => {
    const idx = channels.indexOf(ch)
    if (idx >= 0) channels.splice(idx, 1)
    return 'ok'
  })

  const createChannel = jest.fn((topic: string, _opts?: RealtimeChannelOptions) => {
    const listeners = new Map<string, Array<(payload: unknown) => void>>()
    const ch: FakeChannel = {
      topic: `realtime:${topic}`,
      listeners,
      on: jest.fn((_type: string, filter: { event: string }, cb: (payload: unknown) => void) => {
        const list = listeners.get(filter.event) ?? []
        list.push(cb)
        listeners.set(filter.event, list)
        return ch
      }),
      subscribe: jest.fn((statusCb?: (status: string, err?: Error) => void) => {
        ch.statusCb = statusCb
        statusCb?.('SUBSCRIBED')
        return ch
      })
    }
    channels.push(ch)
    return ch
  })

  const port: RealtimeClientPort = {
    getChannels: () => [...channels] as unknown as RealtimeChannel[],
    removeChannel: (ch) => removeChannel(ch as unknown as FakeChannel),
    channel: (topic, opts) => createChannel(topic, opts) as unknown as RealtimeChannel
  }

  return { port, channels, createChannel, removeChannel }
}

const flushMicrotasks = async () => {
  await new Promise((r) => setTimeout(r, 0))
}

describe('createPrivateTopicHub', () => {
  it('multiplexes two subscribers onto one private channel and tears down only at ref-count zero', async () => {
    const fake = createFakeRealtimeClient()
    const hub = createPrivateTopicHub(fake.port)

    const onInsertA = jest.fn()
    const onInsertB = jest.fn()

    const unsubA = hub.subscribe('notifications:u1', {
      events: { INSERT: onInsertA }
    })
    const unsubB = hub.subscribe('notifications:u1', {
      events: { INSERT: onInsertB }
    })

    await flushMicrotasks()

    expect(fake.createChannel).toHaveBeenCalledTimes(1)
    expect(fake.createChannel).toHaveBeenCalledWith('notifications:u1', {
      config: { private: true }
    })
    expect(hub.getTopicRefCount('notifications:u1')).toBe(2)

    // Emit one broadcast event; both listeners receive it once.
    const ch = fake.channels[0]
    ch.listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n1' } }))
    expect(onInsertA).toHaveBeenCalledTimes(1)
    expect(onInsertB).toHaveBeenCalledTimes(1)

    // Removing A keeps the channel open for B.
    unsubA()
    await flushMicrotasks()
    expect(fake.removeChannel).not.toHaveBeenCalled()
    expect(hub.getTopicRefCount('notifications:u1')).toBe(1)

    ch.listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n2' } }))
    expect(onInsertA).toHaveBeenCalledTimes(1)
    expect(onInsertB).toHaveBeenCalledTimes(2)

    // Removing B drops ref-count to 0 and tears down cleanly.
    unsubB()
    await flushMicrotasks()
    expect(fake.removeChannel).toHaveBeenCalledTimes(1)
    expect(hub.getTopicRefCount('notifications:u1')).toBe(0)
    expect(hub.getActiveTopicCount()).toBe(0)
  })

  it('does not tear down across a synchronous StrictMode unmount and remount', async () => {
    const fake = createFakeRealtimeClient()
    const hub = createPrivateTopicHub(fake.port)

    const unsub1 = hub.subscribe('profile:u2', {
      events: { profile_changed: jest.fn() }
    })
    await flushMicrotasks()
    expect(fake.createChannel).toHaveBeenCalledTimes(1)

    // Synchronous unmount -> remount in the same tick
    unsub1()
    const unsub2 = hub.subscribe('profile:u2', {
      events: { profile_changed: jest.fn() }
    })
    await flushMicrotasks()

    expect(fake.removeChannel).not.toHaveBeenCalled()
    expect(fake.createChannel).toHaveBeenCalledTimes(1)
    expect(hub.getTopicRefCount('profile:u2')).toBe(1)

    unsub2()
    await flushMicrotasks()
    expect(fake.removeChannel).toHaveBeenCalledTimes(1)
  })

  it('serializes a resubscribe behind an in-flight removeChannel without leaking a second channel', async () => {
    const fake = createFakeRealtimeClient()
    const hub = createPrivateTopicHub(fake.port)

    let resolveRemove!: () => void
    fake.removeChannel.mockImplementationOnce(
      (ch: FakeChannel) =>
        new Promise((resolve) => {
          resolveRemove = () => {
            const idx = fake.channels.indexOf(ch)
            if (idx >= 0) fake.channels.splice(idx, 1)
            resolve('ok')
          }
        })
    )

    const unsub1 = hub.subscribe('notifications:u3', {
      events: { INSERT: jest.fn() }
    })
    await flushMicrotasks()
    expect(fake.createChannel).toHaveBeenCalledTimes(1)

    // Unsubscribe starts removeChannel and suspends mid-flight.
    unsub1()
    await Promise.resolve()
    expect(fake.removeChannel).toHaveBeenCalledTimes(1)

    // A new subscriber arrives while removeChannel is still pending.
    const onInsert2 = jest.fn()
    const unsub2 = hub.subscribe('notifications:u3', {
      events: { INSERT: onInsert2 }
    })
    await flushMicrotasks()
    // Must not create a replacement channel before removeChannel finishes.
    expect(fake.createChannel).toHaveBeenCalledTimes(1)

    resolveRemove()
    await flushMicrotasks()
    expect(fake.createChannel).toHaveBeenCalledTimes(2)
    expect(hub.getTopicRefCount('notifications:u3')).toBe(1)

    fake.channels[0].listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n3' } }))
    expect(onInsert2).toHaveBeenCalledTimes(1)

    unsub2()
    await flushMicrotasks()
    expect(hub.getActiveTopicCount()).toBe(0)
  })

  it('serializes overlapping public topic ops (workspace/chatroom) and fans out chatroom-read reconnect statuses', async () => {
    const fake = createFakeRealtimeClient()
    const hub = createPrivateTopicHub(fake.port)
    const order: string[] = []

    // 1. Overlapping public topic teardown + resubscribe on workspace:w1
    const firstPublic = fake.port.channel('workspace:w1')
    let resolvePublicRemove!: () => void
    fake.removeChannel.mockImplementationOnce(
      (ch: FakeChannel) =>
        new Promise((resolve) => {
          order.push('remove:start')
          resolvePublicRemove = () => {
            const idx = fake.channels.indexOf(ch)
            if (idx >= 0) fake.channels.splice(idx, 1)
            order.push('remove:end')
            resolve('ok')
          }
        })
    )

    hub.enqueueTopicOp('workspace:w1', async () => {
      await fake.port.removeChannel(firstPublic)
    })
    hub.enqueueTopicOp('workspace:w1', async ({ removeLeftover }) => {
      order.push('resubscribe:start')
      await removeLeftover()
      fake.port.channel('workspace:w1')
      order.push('resubscribe:end')
    })

    await flushMicrotasks()
    expect(order).toEqual(['remove:start'])

    resolvePublicRemove()
    await flushMicrotasks()
    expect(order).toEqual(['remove:start', 'remove:end', 'resubscribe:start', 'resubscribe:end'])

    // A rejected op must never wedge subsequent ops on the same topic.
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    hub.enqueueTopicOp('chatroom:c1', async () => {
      order.push('chatroom:fail')
      throw new Error('boom')
    })
    hub.enqueueTopicOp('chatroom:c1', async () => {
      order.push('chatroom:recovered')
    })
    await flushMicrotasks()
    expect(order.slice(-2)).toEqual(['chatroom:fail', 'chatroom:recovered'])
    consoleErrorSpy.mockRestore()

    // 2. Private chatroom-read:c1 multiplexes subscribers and fans out reconnect statuses.
    const onReadA = jest.fn()
    const onStatusA = jest.fn()
    const onStatusB = jest.fn()
    const unsubA = hub.subscribe('chatroom-read:c1', {
      events: { 'read:advanced': onReadA },
      onStatus: onStatusA
    })
    const unsubB = hub.subscribe('chatroom-read:c1', {
      events: { 'read:advanced': jest.fn() },
      onStatus: onStatusB
    })
    await flushMicrotasks()

    const readCh = fake.channels.find((c) => c.topic === 'realtime:chatroom-read:c1')
    expect(readCh).toBeDefined()
    expect(onStatusA).toHaveBeenCalledWith('SUBSCRIBED', undefined)
    expect(onStatusB).toHaveBeenCalledWith('SUBSCRIBED', undefined)

    readCh?.statusCb?.('CHANNEL_ERROR')
    readCh?.statusCb?.('SUBSCRIBED')
    expect(onStatusA).toHaveBeenLastCalledWith('SUBSCRIBED', undefined)
    expect(onStatusB).toHaveBeenLastCalledWith('SUBSCRIBED', undefined)

    readCh?.listeners
      .get('read:advanced')
      ?.forEach((cb) => cb({ payload: { user_id: 'u2', seq: 9 } }))
    expect(onReadA).toHaveBeenCalledWith({ payload: { user_id: 'u2', seq: 9 } })

    unsubA()
    unsubB()
    await flushMicrotasks()
    expect(hub.getActiveTopicCount()).toBe(0)
  })

  it('disconnects matching private chatroom topics while keeping account-scoped topics alive', async () => {
    const fake = createFakeRealtimeClient()
    const hub = createPrivateTopicHub(fake.port)

    const unsubNotif = hub.subscribe('notifications:u1', {
      events: { INSERT: jest.fn() }
    })
    hub.subscribe('chatroom-read:c1', {
      events: { 'read:advanced': jest.fn() }
    })
    hub.subscribe('chatroom-read:c2', {
      events: { 'read:advanced': jest.fn() }
    })
    await flushMicrotasks()
    expect(hub.getActiveTopicCount()).toBe(3)

    await hub.disconnectTopics((topic) => topic.startsWith('chatroom-read:'))
    await flushMicrotasks()

    expect(hub.getTopicRefCount('chatroom-read:c1')).toBe(0)
    expect(hub.getTopicRefCount('chatroom-read:c2')).toBe(0)
    expect(hub.getTopicRefCount('notifications:u1')).toBe(1)
    expect(hub.getActiveTopicCount()).toBe(1)
    expect(fake.channels.map((ch) => ch.topic)).toEqual(['realtime:notifications:u1'])

    unsubNotif()
    await flushMicrotasks()
    expect(hub.getActiveTopicCount()).toBe(0)
  })
})
