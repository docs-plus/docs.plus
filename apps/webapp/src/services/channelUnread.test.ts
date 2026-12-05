import type { ChatItem, MessageItem } from '@components/chatroom/types/chat-items'
import { useAuthStore, useChatStore } from '@stores'
import type { Channel } from '@types'
import { resolveHeadingUnreadCount, resolveUnreadCount } from '@utils/unreadDisplay'

import { createChannelUnreadController, type ReadCursorTransportPort } from './channelUnread'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeChannel(overrides: Partial<Channel> & { id: string }): Channel {
  return {
    id: overrides.id,
    workspace_id: 'doc-1',
    heading_id: overrides.heading_id ?? overrides.id,
    unread_message_count: overrides.unread_message_count ?? 0,
    count: overrides.count ?? { message_count: 0 },
    ...overrides
  } as Channel
}

function makeMsg(seq: number, status: MessageItem['status'] = 'sent'): MessageItem {
  return {
    kind: 'message',
    id: `m-${seq}`,
    seq,
    status,
    row: { id: `m-${seq}`, seq } as never
  }
}

describe('channelUnread', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    useAuthStore.setState({ profile: { id: 'user-1' } as never })
    useChatStore.getState().resetPadChatState()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('clamps realtime and anon bumps atomically under tail suppression without clobbering unrelated member patches or leaking closed-channel optimisticUnread', () => {
    const transport: ReadCursorTransportPort = {
      advanceCursor: jest.fn(async () => ({ error: null })),
      fetchLatestSeq: jest.fn(async () => null)
    }
    const controller = createChannelUnreadController({
      transport,
      onReadConfirmed: jest.fn(),
      onMarkReadError: jest.fn()
    })

    controller.syncServer({
      kind: 'hydrate',
      replace: true,
      channels: [
        makeChannel({ id: 'ch-open', heading_id: 'h-open', unread_message_count: 4 }),
        makeChannel({ id: 'ch-closed', heading_id: 'h-closed', unread_message_count: 2 })
      ]
    })

    const session = controller.attachSession('ch-open')
    session.activate()
    session.setAtTail(true, 10)

    // Unrelated member patch (no unread_message_count) preserves existing values & does not leak.
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'ch-closed',
      memberId: 'user-1',
      memberRow: { channel_id: 'ch-closed', member_id: 'user-1', last_read_seq: 5 }
    })
    expect(resolveUnreadCount('ch-closed', useChatStore.getState())).toBe(2)
    expect(useChatStore.getState().optimisticUnread.has('ch-closed')).toBe(false)

    // Server unread bump on closed channel updates `channels` only — never inserts into `optimisticUnread`.
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'ch-closed',
      memberId: 'user-1',
      unreadCount: 5
    })
    expect(resolveUnreadCount('ch-closed', useChatStore.getState())).toBe(5)
    expect(useChatStore.getState().optimisticUnread.has('ch-closed')).toBe(false)

    // Server unread bump AND anon message-count bump on tail-suppressed open channel clamp to 0.
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'ch-open',
      memberId: 'user-1',
      unreadCount: 7
    })
    expect(useChatStore.getState().channels.get('ch-open')?.unread_message_count).toBe(0)
    expect(useChatStore.getState().optimisticUnread.get('ch-open')).toBe(0)
    expect(resolveUnreadCount('ch-open', useChatStore.getState())).toBe(0)

    controller.syncServer({
      kind: 'message-count',
      channelId: 'ch-open',
      messageCount: 15,
      isAuthed: false
    })
    expect(useChatStore.getState().channels.get('ch-open')?.unread_message_count).toBe(0)
    expect(useChatStore.getState().channels.get('ch-open')?.count?.message_count).toBe(15)

    // Detach atomically clears optimisticUnread + peerReadSeq + tail suppression.
    useChatStore.getState().setPeerReadSeq('ch-open', 9)
    session.detach()
    const afterDetach = useChatStore.getState()
    expect(afterDetach.optimisticUnread.has('ch-open')).toBe(false)
    expect(afterDetach.peerReadSeq.has('ch-open')).toBe(false)
    expect(afterDetach.unreadSuppressedChannelId).toBeNull()
  })

  it('debounces read cursor by 1s, skips status !== sent, flushes on pagehide/unmount, and rolls back lastRequestedSeq on RPC error', async () => {
    const firstRpc = deferred<{ error: unknown | null }>()
    const advanceCursor = jest
      .fn<Promise<{ error: unknown | null }>, [string, number]>()
      .mockImplementationOnce(() => firstRpc.promise)
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: null })

    const onReadConfirmed = jest.fn()
    const controller = createChannelUnreadController({
      transport: {
        advanceCursor,
        fetchLatestSeq: jest.fn(async () => null)
      },
      onReadConfirmed,
      onMarkReadError: jest.fn()
    })

    controller.syncServer({
      kind: 'hydrate',
      replace: true,
      channels: [makeChannel({ id: 'ch-1', heading_id: 'h-1', unread_message_count: 5 })]
    })

    const session = controller.attachSession('ch-1')
    session.activate()
    const items: ChatItem[] = [
      makeMsg(10, 'sent'),
      makeMsg(11, 'sent'),
      makeMsg(12, 'pending'),
      makeMsg(13, 'failed')
    ]

    // Walks backward past failed/pending to the last sent row (seq 11).
    session.observeVisible(items, 3)
    expect(advanceCursor).not.toHaveBeenCalled()

    jest.advanceTimersByTime(1000)
    expect(advanceCursor).toHaveBeenCalledTimes(1)
    expect(advanceCursor).toHaveBeenLastCalledWith('ch-1', 11)

    // RPC error rolls lastRequestedSeq back to confirmedSeq (0), so re-observing seq 11 retries.
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    firstRpc.resolve({ error: new Error('db timeout') })
    await Promise.resolve()
    await Promise.resolve()
    warnSpy.mockRestore()

    session.observeVisible(items, 1)
    // Flush (pagehide / unmount) dispatches immediately without waiting 1s.
    session.flush()
    expect(advanceCursor).toHaveBeenCalledTimes(2)
    expect(advanceCursor).toHaveBeenLastCalledWith('ch-1', 11)

    await Promise.resolve()
    await Promise.resolve()
    expect(onReadConfirmed).toHaveBeenCalledWith('ch-1')

    // Detach flushes newly pending seq even if a remounting provider already created a deferred handle during render.
    session.observeVisible([...items, makeMsg(14, 'sent')], 4)
    const nextSession = controller.attachSession('ch-1')
    session.detach()
    nextSession.activate()
    expect(advanceCursor).toHaveBeenCalledTimes(3)
    expect(advanceCursor).toHaveBeenLastCalledWith('ch-1', 14)
    nextSession.detach()
  })

  it('markAsRead resolves #402 heading->channel, cancels stale 1s timer, skips fetchLatestSeq on known live tail, bumps markReadNonce, and guards rollback by mutationEpoch + suppression', async () => {
    const advanceDeferred = deferred<{ error: unknown | null }>()
    const advanceCursor = jest.fn(() => advanceDeferred.promise)
    const fetchLatestSeq = jest.fn(async () => 99)
    const onMarkReadError = jest.fn()

    const controller = createChannelUnreadController({
      transport: { advanceCursor, fetchLatestSeq },
      onReadConfirmed: jest.fn(),
      onMarkReadError
    })

    // #402 channel where channel.id !== heading_id
    controller.syncServer({
      kind: 'hydrate',
      replace: true,
      channels: [
        makeChannel({ id: 'uuid-ch-402', heading_id: 'toc-h-402', unread_message_count: 6 })
      ]
    })

    const session = controller.attachSession('uuid-ch-402')
    session.activate()
    // Queue a debounced scroll at seq 20, then sit at live tail seq 42.
    session.observeVisible([makeMsg(20)], 0)
    session.setAtTail(true, 42)
    expect(useChatStore.getState().markReadNonce).toBe(0)

    // Calling markAsRead by heading toc-id resolves uuid-ch-402, cancels 1s debounce,
    // skips fetchLatestSeq (known live tail = 42), and bumps markReadNonce.
    const markPromise = controller.markAsRead('toc-h-402')
    expect(fetchLatestSeq).not.toHaveBeenCalled()
    expect(advanceCursor).toHaveBeenCalledTimes(1)
    expect(advanceCursor).toHaveBeenCalledWith('uuid-ch-402', 42)
    expect(useChatStore.getState().markReadNonce).toBe(1)
    expect(useChatStore.getState().lastMarkedReadChannelId).toBe('uuid-ch-402')

    // Advancing timer past 1s must NOT fire the cancelled debounced seq 20/42 call.
    jest.advanceTimersByTime(1500)
    expect(advanceCursor).toHaveBeenCalledTimes(1)

    // Even if advanceCursor fails while tail-suppressed, rollback is suppressed.
    advanceDeferred.resolve({ error: new Error('network') })
    const ok = await markPromise
    expect(ok).toBe(false)
    expect(onMarkReadError).toHaveBeenCalledTimes(1)
    expect(resolveHeadingUnreadCount('toc-h-402', useChatStore.getState())).toBe(0)

    // A mid-flight scroll (pendingSeq <= latestSeq) scheduled during markAsRead is cancelled on success.
    const successAdvance = deferred<{ error: unknown | null }>()
    advanceCursor.mockImplementationOnce(() => successAdvance.promise)
    const markOk = controller.markAsRead('toc-h-402')
    session.observeVisible([makeMsg(30)], 0)
    successAdvance.resolve({ error: null })
    expect(await markOk).toBe(true)
    const callsAfterMark = advanceCursor.mock.calls.length
    jest.advanceTimersByTime(1500)
    expect(advanceCursor).toHaveBeenCalledTimes(callsAfterMark)

    // Now test mutationEpoch guard on a detached channel: a newer realtime unread bump
    // arriving while markAsRead is in flight must NOT be overwritten by error rollback.
    session.detach()
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'uuid-ch-402',
      memberId: 'user-1',
      unreadCount: 3
    })
    const secondAdvance = deferred<{ error: unknown | null }>()
    advanceCursor.mockImplementationOnce(() => secondAdvance.promise)

    const p2 = controller.markAsRead('toc-h-402')
    await Promise.resolve()
    // Closed channel falls back to fetchLatestSeq.
    expect(fetchLatestSeq).toHaveBeenCalledWith('uuid-ch-402')

    // Newer server unread arrives mid-flight -> bumps mutationEpoch.
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'uuid-ch-402',
      memberId: 'user-1',
      unreadCount: 9
    })

    secondAdvance.resolve({ error: new Error('stale failure') })
    await p2
    expect(resolveHeadingUnreadCount('toc-h-402', useChatStore.getState())).toBe(9)
  })

  it('seedPersistedSeq prevents first-scroll unread zeroing and ignores subsequent seeds once progressed', () => {
    const controller = createChannelUnreadController({
      transport: {
        advanceCursor: jest.fn(async () => ({ error: null })),
        fetchLatestSeq: jest.fn(async () => null)
      },
      onReadConfirmed: jest.fn(),
      onMarkReadError: jest.fn()
    })

    controller.syncServer({
      kind: 'hydrate',
      replace: true,
      channels: [makeChannel({ id: 'ch-seed', heading_id: 'h-seed', unread_message_count: 4 })]
    })

    const session = controller.attachSession('ch-seed')
    session.activate()
    // User already read up to seq 10; messages 11..14 are unread.
    session.seedPersistedSeq(10)

    const items: ChatItem[] = [makeMsg(8), makeMsg(9), makeMsg(10), makeMsg(11), makeMsg(12)]

    // First viewport walk sees up to seq 11: only 1 message is past persisted cursor 10 -> 4 - 1 = 3.
    session.observeVisible(items, 3)
    expect(resolveUnreadCount('ch-seed', useChatStore.getState())).toBe(3)

    // Re-seeding with stale persisted seq 10 must NOT reset progress.
    session.seedPersistedSeq(10)
    session.observeVisible(items, 4)
    expect(resolveUnreadCount('ch-seed', useChatStore.getState())).toBe(2)

    session.detach()
  })

  it('tracks dirtyHeadingIds per single-channel update and sets all on bulk hydrate/reset', () => {
    const controller = createChannelUnreadController({
      transport: {
        advanceCursor: jest.fn(async () => ({ error: null })),
        fetchLatestSeq: jest.fn(async () => null)
      },
      onReadConfirmed: jest.fn(),
      onMarkReadError: jest.fn()
    })

    controller.syncServer({
      kind: 'hydrate',
      replace: true,
      channels: [
        makeChannel({ id: 'uuid-a', heading_id: 'h-a', unread_message_count: 1 }),
        makeChannel({ id: 'uuid-b', heading_id: 'h-b', unread_message_count: 2 })
      ]
    })
    expect(useChatStore.getState().dirtyHeadingIds).toBe('all')
    const revAfterHydrate = useChatStore.getState().unreadRevision

    // Single-channel realtime update touches ONLY `h-b`, never `'all'` or `'h-a'`.
    controller.syncServer({
      kind: 'member-unread',
      channelId: 'uuid-b',
      memberId: 'user-1',
      unreadCount: 5
    })
    const afterSingle = useChatStore.getState()
    expect(afterSingle.unreadRevision).toBe(revAfterHydrate + 1)
    expect(afterSingle.dirtyHeadingIds).toEqual(['h-b'])
    expect(afterSingle.channelIdByHeadingId.get('h-b')).toBe('uuid-b')

    controller.resetPad()
    expect(useChatStore.getState().dirtyHeadingIds).toBe('all')
    expect(useChatStore.getState().channels.size).toBe(0)
    expect(useChatStore.getState().channelIdByHeadingId.size).toBe(0)
  })
})
