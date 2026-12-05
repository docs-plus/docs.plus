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
})
