jest.mock('@components/TipTap/TipTap', () => ({
  __esModule: true,
  default: jest.fn()
}))

jest.mock('@components/toast', () => ({
  Error: jest.fn(),
  Info: jest.fn(),
  Success: jest.fn()
}))

import * as toast from '@components/toast'
import {
  createSectionChangesController,
  HISTORY_SECTION_MSG,
  isValidSectionTocId,
  type LastLeftLoader,
  parseChangedTocReply,
  parseHeadingStatusReply
} from '@services/sectionChanges'
import { createInitialHistoryState, resetHistoryOnSignOut, useHistoryStore } from '@stores'
import type { HistoryItem } from '@types'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'
import * as Y from 'yjs'

import { clearHistoryDecodeCache } from './historyDecodeCache'
import { createHistorySessionController, resetHistorySessionForMount } from './historySession'
import { HISTORY_LIST_GAP_MS } from './historyStatelessWire'

function createMemoryStatelessPort() {
  const messageListeners = new Set<(data: Record<string, unknown>) => void>()
  const connectListeners = new Set<() => void>()
  const disconnectListeners = new Set<() => void>()
  const destroyListeners = new Set<() => void>()
  const sent: string[] = []

  const port: ProviderStatelessPort = {
    sendStateless(payload: string) {
      sent.push(payload)
    },
    onMessage(handler) {
      messageListeners.add(handler)
      return () => {
        messageListeners.delete(handler)
      }
    },
    onLifecycle({ onConnect, onDisconnect, onDestroy }) {
      if (onConnect) connectListeners.add(onConnect)
      if (onDisconnect) disconnectListeners.add(onDisconnect)
      if (onDestroy) destroyListeners.add(onDestroy)
      return () => {
        if (onConnect) connectListeners.delete(onConnect)
        if (onDisconnect) disconnectListeners.delete(onDisconnect)
        if (onDestroy) destroyListeners.delete(onDestroy)
      }
    }
  }

  return {
    port,
    sent,
    messageListenerCount: () => messageListeners.size,
    emitMessage: (data: Record<string, unknown>) => {
      for (const fn of Array.from(messageListeners)) fn(data)
    },
    emitConnect: () => {
      for (const fn of Array.from(connectListeners)) fn()
    },
    emitDisconnect: () => {
      for (const fn of Array.from(disconnectListeners)) fn()
    },
    emitDestroy: () => {
      for (const fn of Array.from(destroyListeners)) fn()
    }
  }
}

function encodeTinyYdoc(text: string): string {
  const ydoc = new Y.Doc()
  const frag = ydoc.getXmlFragment('default')
  const p = new Y.XmlElement('paragraph')
  p.insert(0, [new Y.XmlText(text)])
  frag.insert(0, [p])
  const bytes = Y.encodeStateAsUpdate(ydoc)
  ydoc.destroy()
  return Buffer.from(bytes).toString('base64')
}

function makeItem(version: number, data?: string): HistoryItem {
  return {
    version,
    createdAt: `2026-12-01T10:0${version}:00.000Z`,
    ...(data !== undefined ? { data } : {})
  }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('sectionChanges parsers & visit lifecycle', () => {
  it('validates tocId bounds, parses changed-toc & heading-status replies, and scopes errors', () => {
    expect(isValidSectionTocId('h1')).toBe(true)
    expect(isValidSectionTocId('12345678-1234-1234-1234-123456789012')).toBe(true)
    expect(isValidSectionTocId('')).toBe(false)
    expect(isValidSectionTocId('a'.repeat(37))).toBe(false)
    expect(isValidSectionTocId('h1\n')).toBe(false)
    expect(isValidSectionTocId('h1\x7f')).toBe(false)

    const since = '2026-12-01T10:00:00.000Z'
    expect(
      parseChangedTocReply(
        {
          msg: 'history.response',
          type: HISTORY_SECTION_MSG,
          mode: 'changed-toc',
          documentId: 'doc-1',
          since,
          changedTocIds: ['h1', 'h2', 'h1', '', 'bad\nid']
        },
        'doc-1',
        since
      )
    ).toEqual({ kind: 'matched', reply: { changedTocIds: ['h1', 'h2'] } })

    expect(
      parseChangedTocReply(
        {
          msg: 'history.response',
          type: HISTORY_SECTION_MSG,
          mode: 'changed-toc',
          documentId: 'doc-1',
          since,
          changedTocIds: ['h1'],
          degraded: true
        },
        'doc-1',
        since
      )
    ).toEqual({ kind: 'matched', reply: { changedTocIds: [], degraded: true } })

    expect(
      parseHeadingStatusReply(
        {
          msg: 'history.response',
          type: HISTORY_SECTION_MSG,
          mode: 'heading-status',
          documentId: 'doc-1',
          tocId: 'h1',
          since,
          status: 'changed',
          changedAt: '2026-12-01T12:00:00.000Z'
        },
        'doc-1',
        'h1',
        since
      )
    ).toEqual({
      kind: 'matched',
      reply: { status: 'changed', changedAt: '2026-12-01T12:00:00.000Z' }
    })

    // Error scoped to another heading must not fail h1.
    expect(
      parseHeadingStatusReply(
        {
          msg: 'history.response',
          type: HISTORY_SECTION_MSG,
          mode: 'heading-status',
          tocId: 'h2',
          error: 'history_failed'
        },
        'doc-1',
        'h1',
        since
      )
    ).toBeNull()
  })

  it('coalesces concurrent resolveLastLeft calls (single-flight) and drops stale doc-switch replies', async () => {
    let resolveDoc1!: (res: { lastLeft: string | null; error: boolean }) => void
    const loader: jest.MockedFunction<LastLeftLoader> = jest
      .fn<ReturnType<LastLeftLoader>, Parameters<LastLeftLoader>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDoc1 = resolve
          })
      )
      .mockResolvedValueOnce({ lastLeft: '2026-12-02T08:00:00.000Z', error: false })

    const sc = createSectionChangesController({
      lastLeftLoader: loader,
      onHeadingStatusRead: jest.fn()
    })
    const mem = createMemoryStatelessPort()

    // Sync starts visit + two concurrent callers join the SAME in-flight RPC (3 -> 1).
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: mem.port })
    const pA = sc.controller.resolveLastLeft('doc-1', 'u1')
    const pB = sc.controller.resolveLastLeft('doc-1', 'u1')
    expect(loader).toHaveBeenCalledTimes(1)
    expect(pA).toBe(pB)

    // Switch to doc-2 before doc-1 resolves -> doc-1 late reply must not overwrite doc-2 state.
    sc.sync({ documentId: 'doc-2', userId: 'u1', provider: mem.port })
    resolveDoc1({ lastLeft: '2026-12-01T08:00:00.000Z', error: false })
    await flushMicrotasks()

    expect(sc.store.getState().visitKey).toBe('u1:doc-2')
    expect(sc.store.getState().lastLeft).toBe('2026-12-02T08:00:00.000Z')
    // Resolved visit returns cached frozen Last left with 0 extra RPCs.
    await expect(sc.controller.resolveLastLeft('doc-2', 'u1')).resolves.toEqual({
      lastLeft: '2026-12-02T08:00:00.000Z',
      error: false
    })
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('sends one changed-toc read per visit, retries on destroy, dedupes heading-status, and reconciles unchanged', async () => {
    const since = '2026-12-01T10:00:00.000Z'
    const onRead = jest.fn()
    const sc = createSectionChangesController({
      lastLeftLoader: jest.fn(async () => ({ lastLeft: since, error: false })),
      onHeadingStatusRead: onRead
    })

    const first = createMemoryStatelessPort()
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: first.port })
    await flushMicrotasks()
    expect(first.sent).toHaveLength(1)

    // Destroy before reply clears tocFetchKey so replacement provider retries.
    first.emitDestroy()
    expect(first.messageListenerCount()).toBe(0)

    const second = createMemoryStatelessPort()
    sc.controller.markViewed('h-viewed')
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: second.port })
    expect(second.sent).toHaveLength(1)

    second.emitMessage({
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'changed-toc',
      documentId: 'doc-1',
      since,
      changedTocIds: ['h-viewed', 'h1', 'h2']
    })
    expect([...sc.store.getState().changedTocIds]).toEqual(['h1', 'h2'])

    // Heading probe dedupes across remounts and removes unchanged from changedTocIds.
    sc.controller.probeHeading('h1')
    sc.controller.probeHeading('h1')
    expect(second.sent).toHaveLength(2)

    second.emitMessage({
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'heading-status',
      documentId: 'doc-1',
      tocId: 'h1',
      since,
      status: 'unchanged'
    })
    expect(sc.store.getState().headingStatusByTocId.get('h1')?.status).toBe('unchanged')
    expect(sc.store.getState().changedTocIds.has('h1')).toBe(false)
    expect(sc.store.getState().changedTocIds.has('h2')).toBe(true)
    expect(onRead).toHaveBeenCalledWith('unchanged')

    sc.controller.clearHeading('h1')
    expect(sc.store.getState().headingStatusByTocId.has('h1')).toBe(false)

    // Destroy during pending heading-status transitions to unknown.
    sc.controller.probeHeading('h2')
    second.emitDestroy()
    expect(sc.store.getState().headingStatusByTocId.get('h2')?.status).toBe('unknown')
  })

  it('tears down old-provider slots on provider swap for the same visit and makes repeated markViewed a no-op', async () => {
    const since = '2026-12-01T10:00:00.000Z'
    const sc = createSectionChangesController({
      lastLeftLoader: jest.fn(async () => ({ lastLeft: since, error: false })),
      onHeadingStatusRead: jest.fn()
    })

    const first = createMemoryStatelessPort()
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: first.port })
    await flushMicrotasks()
    expect(first.sent).toHaveLength(1)
    expect(first.messageListenerCount()).toBe(1)

    // Swapping to a new provider without an explicit destroy tears down first's listeners and retries changed-toc.
    const second = createMemoryStatelessPort()
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: second.port })
    expect(first.messageListenerCount()).toBe(0)
    expect(second.sent).toHaveLength(1)

    // Repeated markViewed on an already-viewed heading is a no-op (no store update).
    sc.controller.markViewed('h1')
    const listener = jest.fn()
    const unsub = sc.store.subscribe(listener)
    sc.controller.markViewed('h1')
    expect(listener).not.toHaveBeenCalled()
    unsub()
  })
})

describe('historySession stateless races', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    clearHistoryDecodeCache()
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-1#history')
  })

  afterEach(() => {
    jest.useRealTimers()
    resetHistoryOnSignOut()
    window.history.replaceState(null, '', '/doc-1')
  })

  it('arbitrates history.watch A-vs-B slots and drops stale echoes without clobbering active version', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v5Data = encodeTinyYdoc('version-5')
    const v3Data = encodeTinyYdoc('version-3')
    const v2Data = encodeTinyYdoc('version-2')

    useHistoryStore.setState({
      list: [makeItem(5), makeItem(3), makeItem(2)],
      loading: false
    })

    // Watch B (v5) and enter Compare A (v3) concurrently.
    controller.watch(5, { updateUrl: false })
    controller.compare({ kind: 'pick-base', version: 3 })

    // Stale echo for v2 naming neither slot is dropped.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 2,
      response: makeItem(2, v2Data)
    })
    expect(useHistoryStore.getState().active).toBeNull()
    expect(useHistoryStore.getState().compare.baseItem).toBeNull()

    // Compare A (v3) lands first -> fills compare.baseItem, does NOT replace active (B).
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      response: makeItem(3, v3Data)
    })
    expect(useHistoryStore.getState().compare.baseItem?.version).toBe(3)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBeNull()
    expect(useHistoryStore.getState().active).toBeNull()

    // B (v5) lands -> sets active and clears pendingWatchVersion.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 5,
      response: makeItem(5, v5Data)
    })
    expect(useHistoryStore.getState().active?.version).toBe(5)
    expect(useHistoryStore.getState().pendingWatchVersion).toBeNull()

    controller.dispose()
  })

  it('preserves pendingCompare on same-doc mount reset and drops it on document switch or explicit exit', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      pendingCompare: {
        kind: 'since',
        documentId: 'doc-1',
        since: '2026-12-01T10:00:00.000Z',
        origin: 'notification'
      }
    })

    // Same-document mount reset retains pendingCompare.
    resetHistorySessionForMount('doc-1')
    expect(useHistoryStore.getState().pendingCompare?.documentId).toBe('doc-1')

    // Document switch drops pendingCompare.
    resetHistorySessionForMount('doc-2')
    expect(useHistoryStore.getState().pendingCompare).toBeNull()

    // Explicit exit clears pendingCompare and #history hash.
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-2',
        tocId: 'h-1',
        since: '2026-12-01T10:00:00.000Z'
      }
    })
    controller.exit()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(window.location.hash).toBe('')

    controller.dispose()
  })

  it('disconnect atomically clears all pending slots and failed silent refresh never blanks loaded rows', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      list: [makeItem(5), makeItem(4)],
      active: makeItem(5),
      loading: false,
      pendingWatchVersion: 4,
      silentListRefresh: true,
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        pendingBaseVersion: 3
      },
      pagination: {
        hasMore: true,
        nextBefore: 4,
        pendingOlderBefore: 4
      }
    })

    // Failed silent refresh clears only silentListRefresh and keeps loaded rows intact.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      error: 'history_failed'
    })
    expect(useHistoryStore.getState().silentListRefresh).toBe(false)
    expect(useHistoryStore.getState().list.map((i) => i.version)).toEqual([5, 4])
    expect(toast.Error).not.toHaveBeenCalled()

    // Disconnect clears every pending slot atomically.
    useHistoryStore.setState({ silentListRefresh: true })
    mem.emitDisconnect()
    const afterDisconnect = useHistoryStore.getState()
    expect(afterDisconnect.pendingWatchVersion).toBeNull()
    expect(afterDisconnect.silentListRefresh).toBe(false)
    expect(afterDisconnect.compare.pendingBaseVersion).toBeNull()
    expect(afterDisconnect.pagination.pendingOlderBefore).toBeNull()

    controller.dispose()
  })

  it('walks deep-linked older versions with cooldown, retries rate-limited once, and cancels on dispose', () => {
    window.history.replaceState(null, '', '/doc-1#history?version=2')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    controller.fetchList()
    expect(mem.sent).toHaveLength(1)

    // Page 1 returns versions 10..6 with hasMore=true, nextBefore=6 (target v2 is below loaded).
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: {
        versions: [makeItem(10), makeItem(6)],
        hasMore: true,
        nextBefore: 6
      }
    })

    // Must wait HISTORY_LIST_GAP_MS before requesting older page.
    expect(mem.sent).toHaveLength(1)
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(2)
    expect(JSON.parse(mem.sent[1])).toMatchObject({ type: 'history.list', beforeVersion: 6 })

    // Rate-limited refusal triggers ONE retry after cooldown.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      error: 'history_failed',
      reason: 'rate-limited',
      beforeVersion: 6
    })
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(3)

    // Page 2 still hasn't reached v2; schedule another walk step, then dispose() before timer fires.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: {
        versions: [makeItem(5), makeItem(4)],
        beforeVersion: 6,
        hasMore: true,
        nextBefore: 4
      }
    })
    controller.dispose()
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS * 2)
    expect(mem.sent).toHaveLength(3)
  })

  it('commits pendingCompare transitions in one atomic setState without flashing compare.active=false', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const baseOld = makeItem(2)
    const head = makeItem(5)
    const baseNew = makeItem(3)
    useHistoryStore.setState({
      list: [head, baseNew, baseOld],
      active: head,
      loading: false,
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: baseOld,
        since: '2026-12-01T10:02:00.000Z'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:03:30.000Z',
        returnToHeadingChat: true
      }
    })

    const observedActiveStates: boolean[] = []
    const unsub = useHistoryStore.subscribe((s) => {
      observedActiveStates.push(s.compare.active)
    })

    controller.resolvePendingCompare()
    unsub()

    expect(observedActiveStates).toEqual([true])
    const next = useHistoryStore.getState()
    expect(next.pendingCompare).toBeNull()
    expect(next.compare.active).toBe(true)
    expect(next.compare.pendingBaseVersion).toBe(3)
    expect(next.compare.sectionTocId).toBe('h-1')
    expect(next.returnToHeadingChatTocId).toBe('h-1')

    controller.dispose()
  })

  it('retries since anchor lookup up to twice in controller before giving up', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const head = makeItem(5)
    useHistoryStore.setState({
      list: [head],
      active: head,
      loading: false,
      pagination: { hasMore: true, nextBefore: 5, pendingOlderBefore: null },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T09:00:00.000Z'
      }
    })

    // Attempt 1
    controller.resolvePendingCompare()
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(1)
    expect(JSON.parse(mem.sent[0])).toMatchObject({
      type: 'history.list',
      since: '2026-12-01T09:00:00.000Z'
    })
    useHistoryStore.setState({ silentListRefresh: false })

    // Attempt 2
    controller.resolvePendingCompare()
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(2)
    useHistoryStore.setState({ silentListRefresh: false })

    // Attempt 3 gives up cleanly and notifies section error.
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(toast.Error).toHaveBeenCalledWith('Could not load the changes for this section.')

    controller.dispose()
  })
})
