import type { ChatItem, MessageRow } from '@components/chatroom/types/chat-items'
import { act, renderHook } from '@testing-library/react'
import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'

type ChannelStub = {
  topic: string
  insertCb?: (payload: { new: MessageRow }) => void
  updateCb?: (payload: { new: MessageRow }) => void
  deleteCb?: (msg: { payload: { id?: string } }) => void
  subscribeCb?: (status: string) => void
  on: jest.Mock
  subscribe: jest.Mock
}

const mockRpc = jest.fn()
const mockRemoveChannel = jest.fn(async () => 'ok')
const channelsByTopic = new Map<string, ChannelStub>()

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    removeChannel: (ch: unknown) => mockRemoveChannel(ch),
    channel: (topic: string) => {
      const stub: ChannelStub = {
        topic,
        on: jest.fn((kind: string, filter: { event?: string }, cb: (...args: any[]) => void) => {
          if (kind === 'postgres_changes' && filter.event === 'INSERT') stub.insertCb = cb
          if (kind === 'postgres_changes' && filter.event === 'UPDATE') stub.updateCb = cb
          if (kind === 'broadcast' && filter.event === 'message:deleted') stub.deleteCb = cb
          return stub
        }),
        subscribe: jest.fn((cb: (status: string) => void) => {
          stub.subscribeCb = cb
          return stub
        })
      }
      channelsByTopic.set(topic, stub)
      return stub
    }
  }
}))

jest.mock('@utils/supabase/subscribePrivateTopic', () => ({
  enqueueRealtimeTopicOp: (
    _topic: string,
    op: (ctx: { removeLeftover: () => Promise<void> }) => Promise<void>
  ) => {
    void op({ removeLeftover: async () => {} })
  },
  privateTopicHub: {
    subscribe: jest.fn(() => jest.fn())
  }
}))

jest.mock('@api', () => ({
  fetchChannelInitialData: jest.fn(async () => ({ data: null, error: null }))
}))

import { useChannelRealtime } from './useChannelRealtime'

function makeRow(id: string, seq: number, overrides: Partial<MessageRow> = {}): MessageRow {
  return {
    id,
    channel_id: 'ch-a',
    content: `msg-${id}`,
    html: null,
    user_id: 'u-1',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
    edited_at: null,
    medias: null,
    metadata: null,
    reactions: null,
    reply_to_message_id: null,
    type: null,
    client_id: null,
    seq,
    ...overrides
  } as MessageRow
}

function makeListHandle(initial: ChatItem[] = []) {
  let items = [...initial]
  const mapSpy = jest.fn((fn: (item: ChatItem) => ChatItem) => {
    items = items.map(fn)
  })
  const appendSpy = jest.fn((added: ChatItem[]) => {
    items = [...items, ...added]
  })
  const insertSpy = jest.fn((added: ChatItem[], idx: number) => {
    items = [...items.slice(0, idx), ...added, ...items.slice(idx)]
  })
  const findAndDeleteSpy = jest.fn((pred: (item: ChatItem) => boolean) => {
    const idx = items.findIndex(pred)
    if (idx >= 0) items.splice(idx, 1)
  })
  const findIndexSpy = jest.fn((pred: (item: ChatItem) => boolean) => items.findIndex(pred))

  const handle = {
    data: {
      map: mapSpy,
      append: appendSpy,
      insert: insertSpy,
      findAndDelete: findAndDeleteSpy,
      findIndex: findIndexSpy
    }
  } as unknown as VirtuosoMessageListMethods<ChatItem, unknown>

  return {
    handle,
    getItems: () => items,
    mapSpy,
    appendSpy,
    insertSpy,
    findAndDeleteSpy
  }
}

describe('useChannelRealtime', () => {
  let rafQueue: Array<FrameRequestCallback> = []
  let origRaf: typeof requestAnimationFrame
  let origCancelRaf: typeof cancelAnimationFrame

  beforeEach(() => {
    channelsByTopic.clear()
    mockRpc.mockReset()
    mockRemoveChannel.mockClear()
    rafQueue = []
    origRaf = globalThis.requestAnimationFrame
    origCancelRaf = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = jest.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    globalThis.cancelAnimationFrame = jest.fn((id: number) => {
      rafQueue[id - 1] = () => {}
    })
  })

  afterEach(() => {
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCancelRaf
  })

  const flushRaf = () => {
    const queued = rafQueue.splice(0)
    for (const cb of queued) cb(0)
  }

  it('isolates channel A catchup and buffers on channel switch so B starts its own catchup cleanly', async () => {
    let resolveCatchupA!: (res: { data: MessageRow[]; error: null }) => void
    const catchupAPromise = new Promise<{ data: MessageRow[]; error: null }>((res) => {
      resolveCatchupA = res
    })

    mockRpc
      .mockImplementationOnce(() => catchupAPromise)
      .mockResolvedValueOnce({
        data: [makeRow('b-2', 2, { channel_id: 'ch-b' })],
        error: null
      })

    const list = makeListHandle()
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 1 as number | null }
    const dataIncludesTailRef = { current: true }

    const { rerender, unmount } = renderHook(
      ({ channelId }: { channelId: string }) =>
        useChannelRealtime({
          channelId,
          listRef,
          newestSeqRef,
          dataIncludesTailRef,
          currentUserId: 'u-1',
          currentUsername: 'alice',
          onBufferedArrival: jest.fn()
        }),
      { initialProps: { channelId: 'ch-a' } }
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    // Buffer an unflushed realtime arrival on A and start an in-flight catchup on A.
    chA.insertCb?.({ new: makeRow('a-buffered', 5, { channel_id: 'ch-a' }) })
    chA.subscribeCb?.('SUBSCRIBED')
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockRpc).toHaveBeenCalledTimes(1)

    // Switch mounted provider to channel B while A's catchup is still pending.
    newestSeqRef.current = 1
    rerender({ channelId: 'ch-b' })
    await act(async () => {
      await Promise.resolve()
    })

    // Channel B's SUBSCRIBED must NOT be blocked by A's still-pending catchup.
    const chB = channelsByTopic.get('chatroom:ch-b')!
    chB.subscribeCb?.('SUBSCRIBED')
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockRpc).toHaveBeenCalledTimes(2)
    expect(mockRpc).toHaveBeenLastCalledWith('fetch_messages_since', {
      p_channel_id: 'ch-b',
      p_since_seq: 1,
      p_limit: 100
    })

    // Now channel A's stale catchup resolves late — its rows must be dropped.
    resolveCatchupA({ data: [makeRow('a-late', 99, { channel_id: 'ch-a' })], error: null })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      flushRaf()
    })

    expect(list.getItems().map((i) => i.id)).toEqual(['b-2'])
    unmount()
  })

  it('batches multiple updates and arrivals into one data.map pass and one insert before pending rows', async () => {
    const existingSent = makeRow('m-1', 1, {
      user_details: {
        id: 'u-1',
        username: 'alice',
        fullname: 'Alice',
        avatar_url: null,
        avatar_updated_at: null
      },
      is_bookmarked: true,
      bookmark_id: 7
    })
    const pendingOwn = makeRow('opt-1', 0, { content: 'pending' })
    const list = makeListHandle([
      { kind: 'message', id: 'm-1', seq: 1, status: 'sent', row: existingSent },
      { kind: 'message', id: 'opt-1', seq: null, status: 'pending', row: pendingOwn }
    ])
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 1 as number | null }
    const dataIncludesTailRef = { current: true }

    const { unmount } = renderHook(() =>
      useChannelRealtime({
        channelId: 'ch-a',
        listRef,
        newestSeqRef,
        dataIncludesTailRef,
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    // One UPDATE on m-1 (without user_details) + two new peer arrivals out of seq order.
    chA.updateCb?.({ new: makeRow('m-1', 1, { content: 'edited' }) })
    chA.insertCb?.({ new: makeRow('m-3', 3) })
    chA.insertCb?.({ new: makeRow('m-2', 2) })

    act(() => {
      flushRaf()
    })

    // Exactly one data.map pass and one batched insert before the pending row.
    expect(list.mapSpy).toHaveBeenCalledTimes(1)
    expect(list.insertSpy).toHaveBeenCalledTimes(1)
    expect(list.appendSpy).not.toHaveBeenCalled()

    const ids = list.getItems().map((i) => i.id)
    expect(ids).toEqual(['m-1', 'm-2', 'm-3', 'opt-1'])

    const updatedM1 = list.getItems()[0]
    expect(updatedM1.kind === 'message' && updatedM1.row.content).toBe('edited')
    expect(updatedM1.kind === 'message' && updatedM1.row.user_details?.username).toBe('alice')
    expect(updatedM1.kind === 'message' && updatedM1.row.is_bookmarked).toBe(true)
    expect(newestSeqRef.current).toBe(3)
    unmount()
  })

  it('defers drain behind replaceInFlightRef without burning rAF attempts and flushes once replace settles', async () => {
    const list = makeListHandle([
      { kind: 'message', id: 'old-1', seq: 1, status: 'sent', row: makeRow('old-1', 1) }
    ])
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 5 as number | null }
    const dataIncludesTailRef = { current: true }

    let resolveReplace!: () => void
    const replacePromise = new Promise<void>((res) => {
      resolveReplace = res
    })
    const replaceInFlightRef: { current: Promise<void> | null } = { current: replacePromise }

    const { unmount } = renderHook(() =>
      useChannelRealtime({
        channelId: 'ch-a',
        listRef,
        newestSeqRef,
        dataIncludesTailRef,
        replaceInFlightRef,
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    // Two arrivals while purge-replace is still landing in Virtuoso.
    chA.insertCb?.({ new: makeRow('m-6', 6) })
    act(() => {
      flushRaf()
    })
    chA.insertCb?.({ new: makeRow('m-7', 7) })
    act(() => {
      flushRaf()
    })

    // Neither arrival should touch the old list while replaceInFlightRef is active,
    // and no busy rAF poll should be queued while paused behind the replace promise.
    expect(list.appendSpy).not.toHaveBeenCalled()
    expect(rafQueue).toHaveLength(0)

    // Purge-replace lands: clear ref and resolve the promise.
    replaceInFlightRef.current = null
    resolveReplace()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      flushRaf()
    })

    expect(list.appendSpy).toHaveBeenCalledTimes(1)
    expect(list.getItems().map((i) => i.id)).toEqual(['old-1', 'm-6', 'm-7'])
    expect(newestSeqRef.current).toBe(7)
    unmount()
  })

  it('clears waitingReplaceRef on channel switch so a late replace from A never triggers a flush on B', async () => {
    const list = makeListHandle()
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 5 as number | null }
    const dataIncludesTailRef = { current: true }

    let resolveReplaceA!: () => void
    const replacePromiseA = new Promise<void>((res) => {
      resolveReplaceA = res
    })
    const replaceInFlightRef: { current: Promise<void> | null } = { current: replacePromiseA }

    const { rerender, unmount } = renderHook(
      ({ channelId }: { channelId: string }) =>
        useChannelRealtime({
          channelId,
          listRef,
          newestSeqRef,
          dataIncludesTailRef,
          replaceInFlightRef,
          currentUserId: 'u-1',
          currentUsername: 'alice',
          onBufferedArrival: jest.fn()
        }),
      { initialProps: { channelId: 'ch-a' } }
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    chA.insertCb?.({ new: makeRow('a-6', 6, { channel_id: 'ch-a' }) })
    act(() => {
      flushRaf()
    })
    expect(list.appendSpy).not.toHaveBeenCalled()

    // Switch channel before A's replace settles.
    replaceInFlightRef.current = null
    rerender({ channelId: 'ch-b' })
    await act(async () => {
      await Promise.resolve()
    })

    resolveReplaceA()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      flushRaf()
    })

    expect(list.appendSpy).not.toHaveBeenCalled()
    expect(list.getItems()).toEqual([])
    unmount()
  })

  it('skips catchup RPCs on historical windows (!dataIncludesTailRef) and never resurrects a message inserted and deleted in the same frame', async () => {
    const list = makeListHandle([
      { kind: 'message', id: 'm-1', seq: 1, status: 'sent', row: makeRow('m-1', 1) }
    ])
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 10 as number | null }
    const dataIncludesTailRef = { current: false }

    const { unmount } = renderHook(() =>
      useChannelRealtime({
        channelId: 'ch-a',
        listRef,
        newestSeqRef,
        dataIncludesTailRef,
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    // Scrolled into history: SUBSCRIBED / focus / online must NOT issue fetch_messages_since.
    chA.subscribeCb?.('SUBSCRIBED')
    window.dispatchEvent(new Event('focus'))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockRpc).not.toHaveBeenCalled()

    // Back at live tail: same-frame INSERT + DELETE must drop the deleted message cleanly.
    dataIncludesTailRef.current = true
    chA.insertCb?.({ new: makeRow('m-2', 2) })
    chA.deleteCb?.({ payload: { id: 'm-2' } })
    chA.insertCb?.({ new: makeRow('m-3', 3) })

    act(() => {
      flushRaf()
    })

    expect(list.getItems().map((i) => i.id)).toEqual(['m-1', 'm-3'])
    expect(newestSeqRef.current).toBe(10)
    unmount()
  })

  it('treats rpc catch-up rows with user_details: null as authoritative while preserving computed columns on realtime updates', async () => {
    const existingRow = makeRow('m-1', 2, {
      user_details: {
        id: 'u-deleted',
        username: 'ghost',
        fullname: 'Ghost',
        avatar_url: null,
        avatar_updated_at: null
      },
      is_bookmarked: true,
      bookmark_id: 42,
      app_brand: 'Claude'
    })
    const list = makeListHandle([
      { kind: 'message', id: 'm-1', seq: 2, status: 'sent', row: existingRow }
    ])
    const listRef = { current: list.handle }
    const newestSeqRef = { current: 1 as number | null }
    const dataIncludesTailRef = { current: true }

    // Catch-up RPC returns authoritative row whose author was deleted (user_details: null)
    // and whose bookmark was removed (is_bookmarked: false, bookmark_id: null).
    mockRpc.mockResolvedValueOnce({
      data: [
        makeRow('m-1', 2, {
          content: 'from-rpc',
          user_details: null,
          is_bookmarked: false,
          bookmark_id: null,
          app_brand: 'AI'
        })
      ],
      error: null
    })

    const { unmount } = renderHook(() =>
      useChannelRealtime({
        channelId: 'ch-a',
        listRef,
        newestSeqRef,
        dataIncludesTailRef,
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
    })

    const chA = channelsByTopic.get('chatroom:ch-a')!
    chA.subscribeCb?.('SUBSCRIBED')
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      flushRaf()
    })

    const afterRpc = list.getItems()[0]
    expect(afterRpc.kind === 'message' && afterRpc.row.content).toBe('from-rpc')
    expect(afterRpc.kind === 'message' && afterRpc.row.user_details).toBeNull()
    expect(afterRpc.kind === 'message' && afterRpc.row.is_bookmarked).toBe(false)
    expect(afterRpc.kind === 'message' && afterRpc.row.bookmark_id).toBeNull()
    expect(afterRpc.kind === 'message' && afterRpc.row.app_brand).toBe('AI')

    // Subsequent raw Realtime UPDATE omits computed columns -> must preserve app_brand & bookmark fields.
    chA.updateCb?.({ new: makeRow('m-1', 2, { content: 'from-realtime' }) })
    act(() => {
      flushRaf()
    })

    const afterRealtime = list.getItems()[0]
    expect(afterRealtime.kind === 'message' && afterRealtime.row.content).toBe('from-realtime')
    expect(afterRealtime.kind === 'message' && afterRealtime.row.is_bookmarked).toBe(false)
    expect(afterRealtime.kind === 'message' && afterRealtime.row.app_brand).toBe('AI')
    unmount()
  })
})
