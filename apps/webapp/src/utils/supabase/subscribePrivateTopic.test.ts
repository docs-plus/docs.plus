type FakeChannel = {
  topic: string
  listeners: Map<string, Array<(payload: unknown) => void>>
  on: jest.Mock
  subscribe: jest.Mock
}

const mockChannels: FakeChannel[] = []
const mockRemoveChannel = jest.fn(async (ch: FakeChannel) => {
  const idx = mockChannels.indexOf(ch)
  if (idx >= 0) mockChannels.splice(idx, 1)
  return 'ok'
})

const mockCreateChannel = jest.fn((topic: string) => {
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
    subscribe: jest.fn((statusCb?: (status: string) => void) => {
      statusCb?.('SUBSCRIBED')
      return ch
    })
  }
  mockChannels.push(ch)
  return ch
})

jest.mock('.', () => ({
  supabaseClient: {
    getChannels: () => [...mockChannels],
    removeChannel: (ch: FakeChannel) => mockRemoveChannel(ch),
    channel: (topic: string, opts?: unknown) => mockCreateChannel(topic, opts)
  }
}))

import { privateTopicHub } from './subscribePrivateTopic'

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('privateTopicHub', () => {
  beforeEach(() => {
    mockChannels.length = 0
    mockCreateChannel.mockClear()
    mockRemoveChannel.mockClear()
  })

  it('multiplexes two subscribers onto one private channel and tears down only at ref-count zero', async () => {
    const onInsertA = jest.fn()
    const onInsertB = jest.fn()

    const unsubA = privateTopicHub.subscribe('notifications:u1', {
      events: { INSERT: onInsertA }
    })
    const unsubB = privateTopicHub.subscribe('notifications:u1', {
      events: { INSERT: onInsertB }
    })

    await flushMicrotasks()

    expect(mockCreateChannel).toHaveBeenCalledTimes(1)
    expect(mockCreateChannel).toHaveBeenCalledWith('notifications:u1', {
      config: { private: true }
    })
    expect(privateTopicHub.getTopicRefCount('notifications:u1')).toBe(2)

    // Emit one broadcast event; both listeners receive it once.
    const ch = mockChannels[0]
    ch.listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n1' } }))
    expect(onInsertA).toHaveBeenCalledTimes(1)
    expect(onInsertB).toHaveBeenCalledTimes(1)

    // Removing A keeps the channel open for B.
    unsubA()
    await flushMicrotasks()
    expect(mockRemoveChannel).not.toHaveBeenCalled()
    expect(privateTopicHub.getTopicRefCount('notifications:u1')).toBe(1)

    ch.listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n2' } }))
    expect(onInsertA).toHaveBeenCalledTimes(1)
    expect(onInsertB).toHaveBeenCalledTimes(2)

    // Removing B drops ref-count to 0 and tears down cleanly.
    unsubB()
    await flushMicrotasks()
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1)
    expect(privateTopicHub.getTopicRefCount('notifications:u1')).toBe(0)
    expect(privateTopicHub.getActiveTopicCount()).toBe(0)
  })

  it('does not tear down across a synchronous StrictMode unmount and remount', async () => {
    const unsub1 = privateTopicHub.subscribe('profile:u2', {
      events: { profile_changed: jest.fn() }
    })
    await flushMicrotasks()
    expect(mockCreateChannel).toHaveBeenCalledTimes(1)

    // Synchronous unmount -> remount in the same tick
    unsub1()
    const unsub2 = privateTopicHub.subscribe('profile:u2', {
      events: { profile_changed: jest.fn() }
    })
    await flushMicrotasks()

    expect(mockRemoveChannel).not.toHaveBeenCalled()
    expect(mockCreateChannel).toHaveBeenCalledTimes(1)
    expect(privateTopicHub.getTopicRefCount('profile:u2')).toBe(1)

    unsub2()
    await flushMicrotasks()
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1)
  })

  it('serializes a resubscribe behind an in-flight removeChannel without leaking a second channel', async () => {
    let resolveRemove!: () => void
    mockRemoveChannel.mockImplementationOnce(
      (ch: FakeChannel) =>
        new Promise((resolve) => {
          resolveRemove = () => {
            const idx = mockChannels.indexOf(ch)
            if (idx >= 0) mockChannels.splice(idx, 1)
            resolve('ok')
          }
        })
    )

    const unsub1 = privateTopicHub.subscribe('notifications:u3', {
      events: { INSERT: jest.fn() }
    })
    await flushMicrotasks()
    expect(mockCreateChannel).toHaveBeenCalledTimes(1)

    // Unsubscribe starts removeChannel and suspends mid-flight.
    unsub1()
    await Promise.resolve()
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1)

    // A new subscriber arrives while removeChannel is still pending.
    const onInsert2 = jest.fn()
    const unsub2 = privateTopicHub.subscribe('notifications:u3', {
      events: { INSERT: onInsert2 }
    })
    await flushMicrotasks()
    // Must not create a replacement channel before removeChannel finishes.
    expect(mockCreateChannel).toHaveBeenCalledTimes(1)

    resolveRemove()
    await flushMicrotasks()
    expect(mockCreateChannel).toHaveBeenCalledTimes(2)
    expect(privateTopicHub.getTopicRefCount('notifications:u3')).toBe(1)

    mockChannels[0].listeners.get('INSERT')?.forEach((cb) => cb({ payload: { id: 'n3' } }))
    expect(onInsert2).toHaveBeenCalledTimes(1)

    unsub2()
    await flushMicrotasks()
    expect(privateTopicHub.getActiveTopicCount()).toBe(0)
  })
})
