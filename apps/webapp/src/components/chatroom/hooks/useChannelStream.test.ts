import type { ChatItem, MessageRow } from '@components/chatroom/types/chat-items'
import { act, renderHook } from '@testing-library/react'
import type { VirtuosoMessageListMethods } from '@virtuoso.dev/message-list'

const mockRpc = jest.fn()
const mockPersistChatMessage = jest.fn()
const mockRetryChatMessage = jest.fn()
const mockCanCommentInDocument = jest.fn(() => true)
const mockProfile: { current: { id: string; username: string; full_name: string } | null } = {
  current: { id: 'u-1', username: 'alice', full_name: 'Alice' }
}

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    rpc: (...args: unknown[]) => mockRpc(...args),
    removeChannel: jest.fn(async () => 'ok'),
    channel: () => {
      const stub = {
        on: jest.fn(() => stub),
        subscribe: jest.fn(() => stub)
      }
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

jest.mock('@stores', () => ({
  useAuthStore: {
    getState: () => ({ profile: mockProfile.current })
  },
  useChatStore: {
    getState: () => ({ setPeerReadSeq: jest.fn() })
  }
}))

jest.mock('@utils/analytics', () => ({
  trackEvent: jest.fn()
}))

jest.mock('@utils/documentAccessPolicy', () => ({
  canCommentInDocument: () => mockCanCommentInDocument()
}))

jest.mock('@components/chatroom/utils/sendChatMessage', () => ({
  persistChatMessage: (...args: unknown[]) => mockPersistChatMessage(...args),
  retryChatMessage: (...args: unknown[]) => mockRetryChatMessage(...args)
}))

import {
  createMessageFlashScheduler,
  MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS
} from '@components/chatroom/utils/messageJumpTiming'

import { useChannelStream } from './useChannelStream'

function makeRow(id: string, seq: number, overrides: Partial<MessageRow> = {}): MessageRow {
  return {
    id,
    channel_id: 'ch-1',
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

function makeWindowResponse(
  rows: MessageRow[],
  overrides: {
    anchor_seq?: number | null
    has_more_before?: boolean
    has_more_after?: boolean
  } = {}
) {
  return {
    data: {
      rows,
      anchor_seq: overrides.anchor_seq ?? null,
      has_more_before: overrides.has_more_before ?? false,
      has_more_after: overrides.has_more_after ?? false
    },
    error: null
  }
}

function makeListHandle(options: { delayPurgeFrames?: number } = {}) {
  let items: ChatItem[] = []
  let pendingLand: { items: ChatItem[]; framesLeft: number } | null = null

  const replaceSpy = jest.fn((next: ChatItem[]) => {
    const delay = options.delayPurgeFrames ?? 0
    if (delay > 0 && items.length > 0) {
      items = []
      pendingLand = { items: [...next], framesLeft: delay }
    } else {
      items = [...next]
      pendingLand = null
    }
  })
  const appendSpy = jest.fn((added: ChatItem[], _scroll?: unknown) => {
    items = [...items, ...added]
  })
  const prependSpy = jest.fn((added: ChatItem[]) => {
    items = [...added, ...items]
  })
  const mapSpy = jest.fn((fn: (item: ChatItem) => ChatItem) => {
    items = items.map(fn)
  })
  const findAndDeleteSpy = jest.fn((pred: (item: ChatItem, index: number) => boolean) => {
    const idx = items.findIndex(pred)
    if (idx >= 0) items.splice(idx, 1)
  })
  const findIndexSpy = jest.fn((pred: (item: ChatItem) => boolean) => items.findIndex(pred))
  const scrollToItemSpy = jest.fn()

  const tickVirtuosoLanding = () => {
    if (!pendingLand) return
    pendingLand.framesLeft--
    if (pendingLand.framesLeft <= 0) {
      items = pendingLand.items
      pendingLand = null
    }
  }

  const handle = {
    data: {
      get: () => items,
      replace: replaceSpy,
      append: appendSpy,
      prepend: prependSpy,
      map: mapSpy,
      findAndDelete: findAndDeleteSpy,
      findIndex: findIndexSpy
    },
    scrollToItem: scrollToItemSpy,
    getScrollLocation: () => ({
      scrollHeight: 800,
      visibleListHeight: 400,
      lastVisibleItemIndex: Math.max(0, items.length - 1)
    })
  } as unknown as VirtuosoMessageListMethods<ChatItem, unknown>

  return {
    handle,
    getItems: () => items,
    replaceSpy,
    appendSpy,
    prependSpy,
    mapSpy,
    scrollToItemSpy,
    tickVirtuosoLanding
  }
}

describe('useChannelStream', () => {
  let rafQueue: Array<FrameRequestCallback> = []
  let origRaf: typeof requestAnimationFrame
  let origCancelRaf: typeof cancelAnimationFrame

  beforeEach(() => {
    mockRpc.mockReset()
    mockPersistChatMessage.mockReset()
    mockRetryChatMessage.mockReset()
    mockCanCommentInDocument.mockReturnValue(true)
    mockProfile.current = { id: 'u-1', username: 'alice', full_name: 'Alice' }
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

  const flushRaf = (onFrame?: () => void) => {
    onFrame?.()
    const queued = rafQueue.splice(0)
    for (const cb of queued) cb(0)
  }

  it('sets newestSeqRef to 0 (not null) on an empty initial window and routes media-only jumps through fetch_media_message_window', async () => {
    mockRpc
      .mockResolvedValueOnce(makeWindowResponse([], { has_more_after: false }))
      .mockResolvedValueOnce(
        makeWindowResponse(
          [makeRow('media-1', 10, { medias: [{ path: 'a.png', type: 'image', name: 'a.png' }] })],
          { has_more_after: true }
        )
      )

    const list = makeListHandle()
    const listRef = { current: list.handle }

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        feedMode: 'media-only',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onAuthRequired: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(result.current.newestSeqRef.current).toBe(0)
    expect(result.current.oldestSeqRef.current).toBeNull()
    expect(result.current.dataIncludesTailRef.current).toBe(true)

    await act(async () => {
      await result.current.snapToPresent()
    })

    expect(mockRpc).toHaveBeenLastCalledWith('fetch_media_message_window', {
      p_channel_id: 'ch-1',
      p_before_seq: undefined,
      p_limit: 80
    })
    // Even if server reported has_more_after, media-only stays at tail.
    expect(result.current.dataIncludesTailRef.current).toBe(true)
    expect(result.current.newestSeqRef.current).toBe(10)
    unmount()
  })

  it('appends synchronously at steady-state tail with smooth own-send scroll and forwards storageVerified', async () => {
    mockRpc.mockResolvedValueOnce(
      makeWindowResponse([makeRow('m-1', 1)], { has_more_after: false })
    )
    let resolvePersist!: (res: { ok: true }) => void
    mockPersistChatMessage.mockImplementationOnce(
      () =>
        new Promise<{ ok: true }>((res) => {
          resolvePersist = res
        })
    )

    const list = makeListHandle()
    const listRef = { current: list.handle }

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onAuthRequired: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Fire send without awaiting microtasks — append must happen synchronously (0 awaits).
    let sendPromise!: Promise<string>
    act(() => {
      sendPromise = result.current.send({ content: 'hello', storageVerified: true })
    })

    expect(list.appendSpy).toHaveBeenCalledTimes(1)
    const scrollFn = list.appendSpy.mock.calls[0][1] as () => string
    expect(scrollFn()).toBe('smooth')
    expect(mockPersistChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'hello', storageVerified: true })
    )

    resolvePersist({ ok: true })
    await expect(sendPromise).resolves.toBe('sent')
    unmount()
  })

  it('coalesces concurrent mid-channel sends onto one snapToPresent and waits for purge-replace landing before appending', async () => {
    // Initial window is mid-channel (has_more_after: true).
    mockRpc.mockResolvedValueOnce(
      makeWindowResponse([makeRow('m-10', 10)], { has_more_after: true })
    )

    let resolveSnapRpc!: (res: ReturnType<typeof makeWindowResponse>) => void
    mockRpc.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveSnapRpc = res
        })
    )
    mockPersistChatMessage.mockResolvedValue({ ok: true })

    // Simulate Virtuoso's 2-frame delayed purge-replace landing.
    const list = makeListHandle({ delayPurgeFrames: 2 })
    const listRef = { current: list.handle }
    const onSnapToPresent = jest.fn()

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onSnapToPresent,
        onAuthRequired: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.dataIncludesTailRef.current).toBe(false)

    // Launch two concurrent sends far from the tail.
    let p1!: Promise<string>
    let p2!: Promise<string>
    act(() => {
      p1 = result.current.send({ content: 'first' })
      p2 = result.current.send({ content: 'second' })
    })

    // Single-flight: only ONE tail fetch RPC (initial + 1 snap = 2 total).
    expect(mockRpc).toHaveBeenCalledTimes(2)
    expect(list.appendSpy).not.toHaveBeenCalled()

    // Resolve the snap RPC: Virtuoso clears the list and parks the tail window for 2 frames.
    resolveSnapRpc(makeWindowResponse([makeRow('m-99', 99)], { has_more_after: false }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // Still landing (frame 1 of 2): neither optimistic send may append yet!
    act(() => {
      flushRaf(list.tickVirtuosoLanding)
    })
    expect(list.appendSpy).not.toHaveBeenCalled()

    // Frame 2 of 2: tail window lands; both sends now append onto the landed tail!
    await act(async () => {
      flushRaf(list.tickVirtuosoLanding)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await expect(Promise.all([p1, p2])).resolves.toEqual(['sent', 'sent'])
    const contents = list
      .getItems()
      .filter((i) => i.kind === 'message')
      .map((i) => (i.kind === 'message' ? i.row.content : ''))
    expect(contents).toEqual(['msg-m-99', 'first', 'second'])
    unmount()
  })

  it('drops an in-flight loadOlder page when snapToPresent replaces the window mid-request', async () => {
    mockRpc.mockResolvedValueOnce(
      makeWindowResponse([makeRow('m-50', 50)], { has_more_before: true, has_more_after: true })
    )

    let resolveOlder!: (res: ReturnType<typeof makeWindowResponse>) => void
    mockRpc
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveOlder = res
          })
      )
      .mockResolvedValueOnce(
        makeWindowResponse([makeRow('m-200', 200)], {
          has_more_before: true,
          has_more_after: false
        })
      )

    const list = makeListHandle()
    const listRef = { current: list.handle }

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onAuthRequired: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    // Start loadOlder on the mid-channel window, then jump to present before it returns.
    let olderPromise!: Promise<void>
    act(() => {
      olderPromise = result.current.loadOlder()
    })

    await act(async () => {
      await result.current.snapToPresent()
    })
    expect(result.current.oldestSeqRef.current).toBe(200)

    // Now the stale loadOlder resolves — epoch mismatch must drop it completely.
    resolveOlder(makeWindowResponse([makeRow('m-10', 10)], { has_more_before: false }))
    await act(async () => {
      await olderPromise
    })

    expect(list.prependSpy).not.toHaveBeenCalled()
    expect(result.current.oldestSeqRef.current).toBe(200)
    expect(result.current.hasMoreOlder).toBe(true)
    unmount()
  })

  it('keeps loadNewer anchored with false autoscroll and drops stale loadNewer after a window replace', async () => {
    mockRpc.mockResolvedValueOnce(
      makeWindowResponse([makeRow('m-10', 10)], { has_more_before: true, has_more_after: true })
    )

    // Return a full 40-row page on the first loadNewer so tail stays false for the epoch-guard check.
    const fullPage = Array.from({ length: 40 }, (_, i) => makeRow(`m-${11 + i}`, 11 + i))
    let resolveStaleNewer!: (res: { data: MessageRow[]; error: null }) => void
    mockRpc
      .mockResolvedValueOnce({ data: fullPage, error: null })
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveStaleNewer = res
          })
      )
      .mockResolvedValueOnce(
        makeWindowResponse([makeRow('m-900', 900)], {
          has_more_before: true,
          has_more_after: false
        })
      )

    const list = makeListHandle()
    const listRef = { current: list.handle }

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onAuthRequired: jest.fn()
      })
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await act(async () => {
      await result.current.loadNewer()
    })
    expect(list.appendSpy).toHaveBeenCalledTimes(1)
    expect(list.appendSpy.mock.calls[0][1]).toBe(false)
    expect(result.current.newestSeqRef.current).toBe(50)
    expect(result.current.dataIncludesTailRef.current).toBe(false)

    // Trigger a second loadNewer, then snapToPresent before it resolves.
    let stalePromise!: Promise<void>
    act(() => {
      stalePromise = result.current.loadNewer()
    })
    await act(async () => {
      await result.current.snapToPresent()
    })
    expect(result.current.newestSeqRef.current).toBe(900)

    resolveStaleNewer({ data: [makeRow('m-51', 51)], error: null })
    await act(async () => {
      await stalePromise
    })

    // Stale loadNewer must not append onto the jumped tail window.
    expect(list.appendSpy).toHaveBeenCalledTimes(1)
    expect(result.current.newestSeqRef.current).toBe(900)
    unmount()
  })

  it('holds a send made during initial window load until the initial window lands', async () => {
    let resolveInitial!: (res: ReturnType<typeof makeWindowResponse>) => void
    mockRpc.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveInitial = res
        })
    )
    mockPersistChatMessage.mockResolvedValue({ ok: true })

    const list = makeListHandle()
    const listRef = { current: list.handle }

    const { result, unmount } = renderHook(() =>
      useChannelStream({
        channelId: 'ch-1',
        listRef,
        anchorKind: 'first_unread',
        currentUserId: 'u-1',
        currentUsername: 'alice',
        onBufferedArrival: jest.fn(),
        onAuthRequired: jest.fn()
      })
    )

    // Fire send while initial load RPC is still pending.
    let sendPromise!: Promise<string>
    act(() => {
      sendPromise = result.current.send({ content: 'early-send' })
    })
    expect(list.appendSpy).not.toHaveBeenCalled()

    // Initial load finishes at tail -> send now appends after the initial window.
    resolveInitial(makeWindowResponse([makeRow('m-1', 1)], { has_more_after: false }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await expect(sendPromise).resolves.toBe('sent')
    const contents = list
      .getItems()
      .filter((i) => i.kind === 'message')
      .map((i) => (i.kind === 'message' ? i.row.content : ''))
    expect(contents).toEqual(['msg-m-1', 'early-send'])
    unmount()
  })

  it('isolates per-window flash schedulers across multiple Floating Chat feeds', () => {
    jest.useFakeTimers()
    try {
      const feedA = document.createElement('div')
      feedA.className = 'message-feed'
      const cardA = document.createElement('div')
      cardA.setAttribute('data-msg-id', 'msg-a')
      feedA.appendChild(cardA)

      const feedB = document.createElement('div')
      feedB.className = 'message-feed'
      const cardB = document.createElement('div')
      cardB.setAttribute('data-msg-id', 'msg-b')
      feedB.appendChild(cardB)

      document.body.append(feedA, feedB)

      const schedulerA = createMessageFlashScheduler(() => feedA)
      const schedulerB = createMessageFlashScheduler(() => feedB)
      const flashA = jest.fn()
      const flashB = jest.fn()

      // Scheduling in B must not cancel A; invalidating B must not cancel A;
      // and A must never match msg-b sitting in B's DOM container.
      schedulerA.schedule(flashA, 'msg-a', MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
      schedulerB.schedule(flashB, 'msg-b', MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
      schedulerB.invalidate()

      jest.advanceTimersByTime(MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
      expect(flashA).toHaveBeenCalledWith('msg-a')
      expect(flashB).not.toHaveBeenCalled()

      // Searching for msg-b inside feedA must not trigger a flash even though msg-b exists in feedB.
      flashA.mockClear()
      schedulerA.schedule(flashA, 'msg-b', MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
      jest.advanceTimersByTime(MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS)
      expect(flashA).not.toHaveBeenCalled()

      schedulerA.invalidate()
      feedA.remove()
      feedB.remove()
    } finally {
      jest.useRealTimers()
    }
  })
})
