jest.mock('@components/TipTap/TipTap', () => ({
  __esModule: true,
  default: jest.fn()
}))

jest.mock('@tiptap/react', () => ({
  useEditor: jest.fn(() => null)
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
  parseHeadingStatusReply,
  sectionChanges,
  useSectionChanges
} from '@services/sectionChanges'
import {
  armCompareSection,
  armCompareSince,
  createInitialHistoryState,
  INITIAL_HISTORY_SECTION_SCOPE,
  resetHistoryOnSignOut,
  useAuthStore,
  useHistoryStore,
  useStore
} from '@stores'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { Schema } from '@tiptap/pm/model'
import type { HistoryItem } from '@types'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'
import React from 'react'
import * as Y from 'yjs'

import { groupSessionsByDay, resolveCompareToggleTarget, resolveVersionMetadata } from './helpers'
import { HistoryCompareBanner } from './HistoryCompareBanner'
import { clearHistoryDecodeCache } from './historyDecodeCache'
import {
  clearHistorySessionOnUnmount,
  createHistorySessionController,
  historySession,
  resetHistorySessionForMount,
  SECTION_TIMELINE_TIMEOUT_MS,
  useHistorySession
} from './historySession'
import {
  HISTORY_LIST_GAP_MS,
  parseHistorySectionTimelinePayload,
  parseHistoryStatelessPayload,
  SECTION_TIMELINE_RETRY_ANON_MS,
  SECTION_TIMELINE_RETRY_SIGNED_IN_MS
} from './historyStatelessWire'
import { useGetVersionInfo } from './hooks/useGetVersionInfo'
import { useHistorySidebarCollapse } from './hooks/useHistorySidebarCollapse'
import type { SectionTimelineEntry } from './types'
import { collectDescendantHeadingTocIds, lookupUniqueSectionRanges } from './utils/sectionRanges'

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

    // section-timeline replies and error envelopes must never be mistaken for changed-toc or heading-status.
    const timelineSuccess = {
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h1',
      since,
      headVersion: 5,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {}
    }
    const timelineError = {
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h1',
      beforeVersion: 40,
      since,
      response: null,
      error: 'history_failed',
      reason: 'unauthorized'
    }
    expect(parseChangedTocReply(timelineSuccess, 'doc-1', since)).toBeNull()
    expect(parseHeadingStatusReply(timelineSuccess, 'doc-1', 'h1', since)).toBeNull()
    expect(parseChangedTocReply(timelineError, 'doc-1', since)).toBeNull()
    expect(parseHeadingStatusReply(timelineError, 'doc-1', 'h1', since)).toBeNull()
    // Bare history_failed carrying beforeVersion is also ignored by non-timeline parsers.
    expect(
      parseChangedTocReply(
        {
          msg: 'history.response',
          type: HISTORY_SECTION_MSG,
          beforeVersion: 10,
          error: 'history_failed'
        },
        'doc-1',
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

  it('multiplexes one listener across concurrent slots, fails in-flight heading probes on provider swap, and drains queued cold-load probes once ready', async () => {
    const since = '2026-12-01T10:00:00.000Z'
    const sc = createSectionChangesController({
      lastLeftLoader: jest.fn(async () => ({ lastLeft: since, error: false })),
      onHeadingStatusRead: jest.fn()
    })

    const first = createMemoryStatelessPort()
    const cleanupNotReady = sc.sync({
      documentId: 'doc-1',
      userId: 'u1',
      provider: first.port,
      ready: false
    })
    await flushMicrotasks()
    expect(first.sent).toHaveLength(0)

    // Child-before-parent useEffect race: parent cleanup resets syncCtx, child calls probeHeading
    // before parent runs sync({ ready: true }); clearHeading cancels queued probe before drain.
    cleanupNotReady()
    sc.controller.probeHeading('h-cold')
    sc.controller.probeHeading('h-cancelled')
    sc.controller.clearHeading('h-cancelled')
    expect(first.sent).toHaveLength(0)

    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: first.port, ready: true })
    // Both changed-toc and drained h-cold sent, multiplexed over ONE message listener!
    expect(first.sent).toHaveLength(2)
    expect(JSON.parse(first.sent[0])).toMatchObject({ mode: 'changed-toc' })
    expect(JSON.parse(first.sent[1])).toMatchObject({ mode: 'heading-status', tocId: 'h-cold' })
    expect(first.messageListenerCount()).toBe(1)
    expect(sc.store.getState().headingStatusByTocId.get('h-cold')?.status).toBe('pending')

    // Provider swap transitions in-flight heading-status probe out of 'pending' -> 'unknown'
    // instead of stranding it, detaches old provider listener, and retries changed-toc.
    const second = createMemoryStatelessPort()
    sc.sync({ documentId: 'doc-1', userId: 'u1', provider: second.port, ready: true })
    expect(first.messageListenerCount()).toBe(0)
    expect(sc.store.getState().headingStatusByTocId.get('h-cold')?.status).toBe('unknown')
    expect(second.sent).toHaveLength(1)
    expect(JSON.parse(second.sent[0])).toMatchObject({ mode: 'changed-toc' })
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
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        coverage: 'complete',
        suggestedCompare: {
          baseVersion: 3,
          targetVersion: 5,
          reason: 'since-changed'
        }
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
    expect(next.sectionScope.tocId).toBe('h-1')
    expect(next.returnToHeadingChat).toEqual({ documentId: 'doc-1', tocId: 'h-1' })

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
        kind: 'since',
        documentId: 'doc-1',
        since: '2026-12-01T09:00:00.000Z',
        origin: 'notification'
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

    // Attempt 3 gives up cleanly without spinning.
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(toast.Error).not.toHaveBeenCalled()

    controller.dispose()
  })

  it('rejects corrupt network Compare A watch payloads, coalesces/cancels armCompareSince, and guards pendingCompare inside the 300ms anchor timer', async () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v5 = makeItem(5, encodeTinyYdoc('v5'))
    useHistoryStore.setState({
      list: [v5, makeItem(3)],
      active: v5,
      appliedVersion: 5,
      loading: false
    })

    // 1. Corrupt network Compare A payload exits Compare cleanly and toasts instead of storing corrupt baseItem.
    controller.compare({ kind: 'pick-base', version: 3 })
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(3)
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      response: makeItem(3, 'not-valid-yjs!!!')
    })
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().compare.baseItem).toBeNull()
    expect(toast.Error).toHaveBeenCalledWith("Can't compare this version")

    // 2. 300ms resolveSinceAnchor timer aborts if pendingCompare is cleared before firing.
    mem.sent.length = 0
    useHistoryStore.setState({
      list: [v5],
      active: v5,
      loading: false,
      pagination: { hasMore: true, nextBefore: 5, pendingOlderBefore: null },
      pendingCompare: {
        kind: 'since',
        documentId: 'doc-1',
        since: '2026-12-01T09:00:00.000Z',
        origin: 'notification'
      }
    })
    controller.resolvePendingCompare()
    useHistoryStore.setState({ pendingCompare: null })
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(0)

    // 3. Coalesced armCompareSince returns the same in-flight promise, and dispose() cancels it.
    let resolveLastLeft!: (res: { lastLeft: string | null; error: boolean }) => void
    const spy = jest.spyOn(sectionChanges, 'resolveLastLeft').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLastLeft = resolve
        })
    )
    const p1 = armCompareSince({ documentId: 'doc-1', memberId: 'u1', origin: 'notification' })
    const p2 = armCompareSince({ documentId: 'doc-1', memberId: 'u1', origin: 'url' })
    expect(p1).toBe(p2)
    expect(spy).toHaveBeenCalledTimes(1)

    controller.dispose()
    resolveLastLeft({ lastLeft: '2026-12-01T09:00:00.000Z', error: false })
    await p1
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    spy.mockRestore()
  })
})

describe('sectionScope lifecycle, decoupling, and mount/exit races (#930)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    clearHistoryDecodeCache()
    sectionChanges.reset()
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-1#history')
  })

  afterEach(() => {
    jest.restoreAllMocks()
    resetHistoryOnSignOut()
    sectionChanges.reset()
    useAuthStore.setState({ profile: null, loading: false })
    window.history.replaceState(null, '', '/doc-1')
  })

  it('preserves sectionScope and returnToHeadingChat on same-doc mount, switches on hash-section/cross-doc changes, and seeds pendingCompare on cold reload', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1')
    useHistoryStore.setState({
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Intro'
      },
      returnToHeadingChat: { documentId: 'doc-1', tocId: 'h-1' }
    })

    // Same-document mount keeps headingText and returnToHeadingChat.
    resetHistorySessionForMount('doc-1')
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-1',
      tocId: 'h-1',
      headingText: 'Intro'
    })
    expect(useHistoryStore.getState().returnToHeadingChat).toEqual({
      documentId: 'doc-1',
      tocId: 'h-1'
    })

    // Same-doc hash-section change replaces sectionScope from hash.
    window.history.replaceState(null, '', '/doc-1#history?section=h-2')
    resetHistorySessionForMount('doc-1')
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-1',
      tocId: 'h-2',
      headingText: null
    })
    expect(useHistoryStore.getState().pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-1',
      tocId: 'h-2',
      since: null
    })

    // Document switch to plain `#history` drops sectionScope and returnToHeadingChat (even with empty scope).
    window.history.replaceState(null, '', '/doc-2#history')
    resetHistorySessionForMount('doc-2')
    expect(useHistoryStore.getState().sectionScope.tocId).toBeNull()
    expect(useHistoryStore.getState().returnToHeadingChat).toBeNull()

    // Cross-doc navigation directly to `/doc-3#history?section=h-3` hydrates new doc scope & seeds pendingCompare.
    useHistoryStore.setState({
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-2',
        tocId: 'h-old',
        headingText: 'Old Doc Heading'
      },
      returnToHeadingChat: { documentId: 'doc-2', tocId: 'h-old' }
    })
    window.history.replaceState(null, '', '/doc-3#history?section=h-3')
    resetHistorySessionForMount('doc-3')
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-3',
      tocId: 'h-3',
      headingText: null
    })
    expect(useHistoryStore.getState().returnToHeadingChat).toBeNull()
    expect(useHistoryStore.getState().pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-3',
      tocId: 'h-3',
      since: null
    })

    // Cold reload (`s.sectionScope.tocId === null`) hydrates from `#history?section=h-cold` and
    // seeds `pendingCompare` once `documentId` resolves; explicit `?version=` suppresses seeding.
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-2#history?section=h-cold')
    resetHistorySessionForMount(undefined)
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: null,
      tocId: 'h-cold'
    })
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    resetHistorySessionForMount('doc-2')
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-2',
      tocId: 'h-cold'
    })
    expect(useHistoryStore.getState().pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-2',
      tocId: 'h-cold',
      since: null
    })

    // Pre-adoption `?version=4#history?section=h-cold` must NOT seed pendingCompare.
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-2?version=4#history?section=h-cold')
    resetHistorySessionForMount('doc-2')
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-cold')
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
  })

  it('preserves sectionScope across Hide changes, Compare toggle, watch onto A, and watch errors; clearSectionScope drops scope & hash while keeping Compare', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1&version=5')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v5 = makeItem(5)
    const v3 = makeItem(3)
    useHistoryStore.setState({
      list: [v5, v3],
      active: v5,
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Intro',
        timelineStatus: 'degraded'
      },
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: v3
      }
    })

    // Hide changes (`exit`) never wipes sectionScope.
    controller.compare({ kind: 'exit' })
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(useHistoryStore.getState().sectionScope.headingText).toBe('Intro')

    // Toggling Compare back ON keeps sectionScope intact.
    controller.compare({ kind: 'toggle' })
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(3)
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')

    // Compare A watch failure clears compare without dropping sectionScope.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      error: 'history_failed'
    })
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')

    // Switching B onto Compare A resets compare without dropping sectionScope.
    useHistoryStore.setState({
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: v3
      }
    })
    controller.watch(3)
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(window.location.hash).toBe('#history?section=h-1&version=3')

    // clearSectionScope (and compare show-whole-doc) strips section= from hash while keeping compare.active.
    useHistoryStore.setState({
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: v3
      }
    })
    controller.clearSectionScope()
    expect(useHistoryStore.getState().sectionScope).toEqual(INITIAL_HISTORY_SECTION_SCOPE)
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(window.location.hash).toBe('#history?version=3')

    controller.dispose()
  })

  it('keeps sectionScope and suppresses dead-end toasts on unchanged / baseline-pruned / lastLeft === null / resolveLastLeft error, while keeping whole-doc since toasts', async () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const head = makeItem(5)
    // 1. Section pendingCompare hitting `unchanged` (since after head.createdAt) in degraded fallback:
    useHistoryStore.setState({
      list: [head],
      active: head,
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Intro',
        timelineStatus: 'degraded'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:09:00.000Z'
      }
    })
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(toast.Info).not.toHaveBeenCalled()

    // 1b. Section pendingCompare hitting `baseline-pruned` (since before oldest retained head):
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:00:00.000Z'
      }
    })
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(toast.Info).not.toHaveBeenCalled()

    // 2. Whole-doc `since` pendingCompare hitting `unchanged` STILL fires toast.Info:
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'since',
        documentId: 'doc-1',
        since: '2026-12-01T10:09:00.000Z',
        origin: 'notification'
      }
    })
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(toast.Info).toHaveBeenCalledWith('Nothing changed since you left.')

    // 3. `syncPendingCompare` with `lastLeft === null` keeps sectionScope and fires no toast.
    jest.clearAllMocks()
    useAuthStore.setState({ profile: { id: 'user-1' } as never, loading: false })
    const resolveSpy = jest
      .spyOn(sectionChanges, 'resolveLastLeft')
      .mockResolvedValueOnce({ lastLeft: null, error: false })
      .mockResolvedValueOnce({ lastLeft: null, error: true })

    useHistoryStore.setState({
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Intro'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: null
      }
    })

    controller.syncPendingCompare()
    await flushMicrotasks()
    expect(resolveSpy).toHaveBeenCalledTimes(1)
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(toast.Info).not.toHaveBeenCalled()
    expect(toast.Error).not.toHaveBeenCalled()

    // 4. `resolveLastLeft` error keeps sectionScope and fires no dead-end toast.
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: null
      }
    })
    controller.syncPendingCompare()
    await flushMicrotasks()
    expect(resolveSpy).toHaveBeenCalledTimes(2)
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(toast.Error).not.toHaveBeenCalled()

    controller.dispose()
  })

  it('enforces strict URL precedence when #history?section=<tocId>&version=<n> carries an explicit version', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1&version=3')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v5 = makeItem(5)
    const v3 = makeItem(3)
    useHistoryStore.setState({
      list: [v5, v3],
      active: v3,
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:03:30.000Z'
      }
    })

    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().active?.version).toBe(3)
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    expect(mem.sent).toHaveLength(0)

    controller.dispose()
  })

  it('armCompareSince resets stale sectionScope and exit stores document-scoped pendingReturnToc across unmount', async () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1')
    useSectionChanges.setState({ changedTocIds: new Set(['h-1']) })

    // armCompareSection eagerly sets sectionScope without marking viewed yet.
    await armCompareSection({
      documentId: 'doc-1',
      tocId: 'h-1',
      headingText: 'Overview',
      since: null
    })
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-1',
      tocId: 'h-1',
      headingText: 'Overview'
    })
    expect(useSectionChanges.getState().viewedTocIds.has('h-1')).toBe(false)

    // armCompareSince clears stale sectionScope.
    await armCompareSince({
      documentId: 'doc-1',
      baselineAt: '2026-12-01T10:00:00.000Z'
    })
    expect(useHistoryStore.getState().sectionScope).toEqual(INITIAL_HISTORY_SECTION_SCOPE)
    expect(useHistoryStore.getState().pendingCompare).toMatchObject({
      kind: 'since',
      documentId: 'doc-1'
    })

    // Exiting from section scope (without returnToHeadingChat) preserves document-scoped pendingReturnToc through unmount.
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1',
      getIsMobile: () => false
    })
    useHistoryStore.setState({
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-return'
      },
      returnToHeadingChat: null
    })
    controller.exit()
    expect(window.location.hash).toBe('')
    expect(useHistoryStore.getState().pendingReturnToc).toEqual({
      documentId: 'doc-1',
      tocId: 'h-return'
    })
    expect(useHistoryStore.getState().sectionScope).toEqual(INITIAL_HISTORY_SECTION_SCOPE)

    // Unmount cleanup while leaving History keeps pendingReturnToc intact for the live pad.
    clearHistorySessionOnUnmount()
    expect(useHistoryStore.getState().pendingReturnToc).toEqual({
      documentId: 'doc-1',
      tocId: 'h-return'
    })
    expect(useHistoryStore.getState().sectionScope).toEqual(INITIAL_HISTORY_SECTION_SCOPE)

    controller.dispose()
  })

  it('clears pendingCompare on history.watch rate-limited so pending-compare cannot spin in a loop', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v5 = makeItem(5)
    const v3 = makeItem(3)
    useHistoryStore.setState({
      list: [v5, v3],
      active: v3,
      loading: true,
      pendingWatchVersion: 5,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:03:30.000Z'
      }
    })

    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      error: 'history_failed',
      reason: 'rate-limited',
      version: 5
    })

    expect(useHistoryStore.getState().pendingWatchVersion).toBeNull()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-1')
    // Calling resolvePendingCompare again sends 0 extra watch requests.
    controller.resolvePendingCompare()
    expect(mem.sent).toHaveLength(0)

    controller.dispose()
  })

  it('opens pre-adoption ?version=<n>#history?section=<id> directly instead of jumping to head', () => {
    window.history.replaceState(null, '', '/doc-1?version=3#history?section=h-1')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    controller.fetchList()
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: {
        versions: [makeItem(5), makeItem(3)],
        hasMore: false
      }
    })

    expect(useHistoryStore.getState().pendingWatchVersion).toBe(3)
    expect(JSON.parse(mem.sent[1])).toMatchObject({ type: 'history.watch', version: 3 })

    controller.dispose()
  })

  it('armCompareSection cancels an in-flight armCompareSince resolution', async () => {
    let resolveLastLeft!: (res: { lastLeft: string | null; error: boolean }) => void
    jest.spyOn(sectionChanges, 'resolveLastLeft').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLastLeft = resolve
        })
    )

    const sincePromise = armCompareSince({ documentId: 'doc-1', memberId: 'user-1' })
    await armCompareSection({
      documentId: 'doc-1',
      tocId: 'h-race',
      headingText: 'Winner',
      since: null
    })

    resolveLastLeft({ lastLeft: '2026-12-01T10:00:00.000Z', error: false })
    await sincePromise

    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      documentId: 'doc-1',
      tocId: 'h-race',
      headingText: 'Winner'
    })
    expect(useHistoryStore.getState().pendingCompare).toMatchObject({
      kind: 'section',
      tocId: 'h-race'
    })
  })

  it('marks viewed on useHistorySession mount for matching (documentId, tocId) without waiting for list/active', async () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-deferred')
    useSectionChanges.setState({ changedTocIds: new Set(['h-deferred']) })
    const prevMetadata = useStore.getState().settings.metadata
    useStore.getState().setWorkspaceSetting('metadata', {
      ...prevMetadata,
      documentId: 'doc-1'
    })

    await armCompareSection({
      documentId: 'doc-1',
      tocId: 'h-deferred',
      headingText: 'Deferred section',
      since: null
    })
    // Pre-mount: not yet marked viewed.
    expect(useSectionChanges.getState().viewedTocIds.has('h-deferred')).toBe(false)

    // As soon as History mounts for matching (documentId, tocId), markViewed runs immediately
    // so pressing Back before WS list settles never re-flashes SectionChangeLine.
    const hook = renderHook(() => useHistorySession())
    expect(useSectionChanges.getState().viewedTocIds.has('h-deferred')).toBe(true)
    expect(useSectionChanges.getState().changedTocIds.has('h-deferred')).toBe(false)

    hook.unmount()
    useStore.getState().setWorkspaceSetting('metadata', prevMetadata)
  })
})

describe('historyDecodeCache watch reuse and sidebar Compare A auto-expand (#932)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    clearHistoryDecodeCache()
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-1#history')
  })

  afterEach(() => {
    resetHistoryOnSignOut()
    window.history.replaceState(null, '', '/doc-1')
  })

  it('serves revisited watch() and compare pick-base from historyDecodeCache with 0 history.watch frames and drops stale WS replies', () => {
    const mem = createMemoryStatelessPort()
    const setContent = jest.fn()
    const fakeEditor = {
      isDestroyed: false,
      commands: { setContent }
    } as never

    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    resetHistorySessionForMount('doc-1')

    const v5Data = encodeTinyYdoc('version-5')
    const v4Data = encodeTinyYdoc('version-4')
    const v3Data = encodeTinyYdoc('version-3')

    useHistoryStore.setState({
      list: [makeItem(5), makeItem(4), makeItem(3)],
      editor: fakeEditor,
      loading: false
    })

    // First watch of v5 and compare pick-base v3 hit the wire once each.
    controller.watch(5, { updateUrl: false })
    expect(mem.sent).toHaveLength(1)
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 5,
      response: makeItem(5, v5Data)
    })
    expect(useHistoryStore.getState().active?.version).toBe(5)
    expect(useHistoryStore.getState().loading).toBe(false)
    expect(setContent).toHaveBeenCalledTimes(1)

    controller.compare({ kind: 'pick-base', version: 3 })
    expect(mem.sent).toHaveLength(2)
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      response: makeItem(3, v3Data)
    })
    expect(useHistoryStore.getState().compare.baseItem?.version).toBe(3)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBeNull()

    // Revisit v3 as B -> served from cache with 0 new WS frames.
    controller.watch(3, { updateUrl: false })
    expect(mem.sent).toHaveLength(2)
    expect(useHistoryStore.getState().active?.version).toBe(3)
    expect(useHistoryStore.getState().loading).toBe(false)
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(setContent).toHaveBeenCalledTimes(2)

    // Compare against already-cached v5 -> served from cache with 0 new WS frames.
    controller.compare({ kind: 'pick-base', version: 5 })
    expect(mem.sent).toHaveLength(2)
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.baseItem?.version).toBe(5)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBeNull()

    // Start uncached watch(4) (sends 1 WS frame), then immediately switch to cached v5 ->
    // v5 hydrates with 0 extra WS frames and v4's late WS reply is ignored cleanly.
    controller.watch(4, { updateUrl: false })
    expect(mem.sent).toHaveLength(3)
    expect(useHistoryStore.getState().pendingWatchVersion).toBe(4)

    controller.watch(5, { updateUrl: false })
    expect(mem.sent).toHaveLength(3)
    expect(useHistoryStore.getState().active?.version).toBe(5)
    expect(useHistoryStore.getState().pendingWatchVersion).toBeNull()
    expect(useHistoryStore.getState().loading).toBe(false)

    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 4,
      response: makeItem(4, v4Data)
    })
    expect(useHistoryStore.getState().active?.version).toBe(5)

    // Clearing cache via doc switch forces a fresh history.watch frame.
    resetHistorySessionForMount('doc-2')
    useHistoryStore.setState({ editor: fakeEditor, list: [makeItem(5)], loading: false })
    controller.watch(5, { updateUrl: false })
    expect(mem.sent).toHaveLength(4)

    // Sign-out also wipes cached snapshots.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 5,
      response: makeItem(5, v5Data)
    })
    resetHistoryOnSignOut()
    useHistoryStore.setState({ editor: fakeEditor, list: [makeItem(5)], loading: false })
    controller.watch(5, { updateUrl: false })
    expect(mem.sent).toHaveLength(5)

    controller.dispose()
  })

  it('auto-expands both active B and Compare base A day/session groups in useHistorySidebarCollapse', () => {
    const items: HistoryItem[] = [
      { version: 10, createdAt: '2026-12-03T10:05:00.000Z' },
      { version: 9, createdAt: '2026-12-03T10:04:00.000Z' },
      { version: 2, createdAt: '2026-12-01T09:01:00.000Z' },
      { version: 1, createdAt: '2026-12-01T09:00:00.000Z' }
    ]
    const grouped = groupSessionsByDay(items)
    const dayKeys = Object.keys(grouped)
    expect(dayKeys).toHaveLength(2)

    const { result, rerender } = renderHook(
      ({
        groups,
        active,
        base
      }: {
        groups: ReturnType<typeof groupSessionsByDay>
        active: number
        base: number | null
      }) => useHistorySidebarCollapse(groups, active, base),
      { initialProps: { groups: grouped, active: 10, base: null as number | null } }
    )

    // Initially only B's day and multi-version session are open.
    expect(result.current.openDays.has(dayKeys[0])).toBe(true)
    expect(result.current.openDays.has(dayKeys[1])).toBe(false)
    expect(result.current.expandedSessions.has('session-10')).toBe(true)
    expect(result.current.expandedSessions.has('session-2')).toBe(false)

    // Entering Compare with base A = v1 auto-expands A's day and session as well.
    rerender({ groups: grouped, active: 10, base: 1 })
    expect(result.current.openDays.has(dayKeys[0])).toBe(true)
    expect(result.current.openDays.has(dayKeys[1])).toBe(true)
    expect(result.current.expandedSessions.has('session-10')).toBe(true)
    expect(result.current.expandedSessions.has('session-2')).toBe(true)

    // Re-rendering with same versions preserves Set references (no state churn).
    const prevOpenDays = result.current.openDays
    const prevExpanded = result.current.expandedSessions
    rerender({ groups: grouped, active: 10, base: 1 })
    expect(result.current.openDays).toBe(prevOpenDays)
    expect(result.current.expandedSessions).toBe(prevExpanded)

    // Manually collapsing a day or session survives a silent `document:saved` list refresh
    // that creates a fresh `groupedByDay` object reference while keeping the same active/base targets.
    act(() => {
      result.current.toggleDay(dayKeys[0])
      result.current.toggleSession('session-2')
    })
    expect(result.current.openDays.has(dayKeys[0])).toBe(false)
    expect(result.current.expandedSessions.has('session-2')).toBe(false)

    const refreshedGrouped = groupSessionsByDay([
      { version: 11, createdAt: '2026-12-03T10:15:00.000Z' },
      ...items
    ])
    rerender({ groups: refreshedGrouped, active: 10, base: 1 })
    expect(result.current.openDays.has(dayKeys[0])).toBe(false)
    expect(result.current.expandedSessions.has('session-2')).toBe(false)
  })

  it('drops stale rate-limited / bare null watch errors after cache hit, merges list metadata on cache hit, rejects enterCompare onto pendingWatchVersion, and clears appliedVersion on decode_failed', () => {
    const mem = createMemoryStatelessPort()
    const setContent = jest.fn()
    const fakeEditor = {
      isDestroyed: false,
      commands: { setContent }
    } as never

    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    resetHistorySessionForMount('doc-1')
    const v5Data = encodeTinyYdoc('version-5')
    const v3Data = encodeTinyYdoc('version-3')

    const v5ListRow: HistoryItem = {
      version: 5,
      createdAt: '2026-12-01T10:05:00.000Z',
      commitMessage: 'Named milestone',
      trigger: 'manual',
      triggeredBy: 'user-a',
      contributors: ['user-a', 'user-b']
    }
    const v3ListRow: HistoryItem = {
      version: 3,
      createdAt: '2026-12-01T10:03:00.000Z',
      commitMessage: 'Earlier save',
      trigger: 'restore',
      triggeredBy: 'user-b',
      contributors: ['user-b']
    }

    useHistoryStore.setState({
      list: [v5ListRow, makeItem(4), v3ListRow],
      editor: fakeEditor,
      loading: false
    })

    // Populate cache via WS watch responses (which lack trigger/triggeredBy/contributors).
    controller.watch(5, { updateUrl: false })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 5,
      response: makeItem(5, v5Data)
    })
    expect(useHistoryStore.getState().appliedVersion).toBe(5)

    controller.watch(3, { updateUrl: false })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      response: makeItem(3, v3Data)
    })
    expect(useHistoryStore.getState().appliedVersion).toBe(3)

    // Cache-hit watch(5) preserves fresh list metadata (trigger, triggeredBy, contributors, commitMessage).
    controller.watch(5, { updateUrl: false })
    expect(useHistoryStore.getState().active).toEqual({ ...v5ListRow, data: v5Data })
    expect(useHistoryStore.getState().appliedVersion).toBe(5)

    // Cache-hit compare pick-base(3) also merges freshest list metadata.
    controller.compare({ kind: 'pick-base', version: 3 })
    expect(useHistoryStore.getState().compare.baseItem).toEqual({ ...v3ListRow, data: v3Data })

    // Start uncached watch(4): enterCompare(4) must be rejected while v4 is pendingWatchVersion.
    controller.watch(4, { updateUrl: false })
    expect(useHistoryStore.getState().pendingWatchVersion).toBe(4)
    expect(controller.enterCompare(4)).toBe(false)

    // Switch to cached v5 -> clears pendingWatchVersion.
    controller.watch(5, { updateUrl: false })
    expect(useHistoryStore.getState().pendingWatchVersion).toBeNull()
    jest.clearAllMocks()

    // Stale rate-limited (echoing v4 or bare) and stale bare response:null / history_failed are ignored.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      error: 'history_failed',
      reason: 'rate-limited',
      version: 4
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      error: 'history_failed',
      reason: 'rate-limited'
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      response: null
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      error: 'history_failed'
    })
    expect(toast.Info).not.toHaveBeenCalled()
    expect(toast.Error).not.toHaveBeenCalled()
    expect(useHistoryStore.getState().active?.version).toBe(5)
    expect(useHistoryStore.getState().appliedVersion).toBe(5)

    // decode_failed clears appliedVersion so stale editor DOM can never be treated as active version.
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      controller.watch(4, { updateUrl: false })
      mem.emitMessage({
        msg: 'history.response',
        type: 'history.watch',
        version: 4,
        response: makeItem(4, 'not-valid-base64!!!')
      })
      expect(useHistoryStore.getState().active?.version).toBe(4)
      expect(useHistoryStore.getState().appliedVersion).toBeNull()
      expect(useHistoryStore.getState().loading).toBe(false)
      expect(toast.Error).toHaveBeenCalledTimes(1)
    } finally {
      consoleErrorSpy.mockRestore()
    }

    controller.dispose()
  })
})

describe('section-timeline edit log, smart auto-compare, and off-page metadata resilience (#934)', () => {
  const makeTimelineEntry = (
    version: number,
    beforeVersion: number | null,
    overrides?: Partial<SectionTimelineEntry>
  ): SectionTimelineEntry => ({
    version,
    beforeVersion,
    createdAt: `2026-12-01T10:${String(version % 60).padStart(2, '0')}:00.000Z`,
    commitMessage: null,
    trigger: 'websocket',
    triggeredBy: 'user-a',
    contributors: ['user-a'],
    changeKind: 'edited',
    ...overrides
  })

  const makeFakeEditor = () =>
    ({
      isDestroyed: false,
      commands: { setContent: jest.fn() }
    }) as never

  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    clearHistoryDecodeCache()
    sectionChanges.reset()
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-1#history?section=h-1')
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
    resetHistoryOnSignOut()
    sectionChanges.reset()
    useAuthStore.setState({ profile: null, loading: false })
    window.history.replaceState(null, '', '/doc-1')
  })

  it('parses section-timeline success & failure frames while isolating historyStatelessPayload', () => {
    const successFrame = {
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      since: '2026-12-01T10:00:00.000Z',
      headVersion: 10,
      entries: [makeTimelineEntry(8, 7, { changeKind: 'added' })],
      hasMoreOlder: true,
      nextBeforeVersion: 2,
      coverage: 'complete',
      oldestTrackedVersion: 2,
      profiles: {
        'user-a': {
          id: 'user-a',
          avatar_url: null,
          avatar_updated_at: null,
          full_name: 'Ada',
          display_name: 'Ada'
        }
      },
      suggestedCompare: {
        baseVersion: 7,
        targetVersion: 10,
        reason: 'last-section-edit',
        lastEditVersion: 8,
        lastEditAt: '2026-12-01T10:08:00.000Z'
      }
    }
    const parsed = parseHistorySectionTimelinePayload(successFrame)
    expect(parsed).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h-1',
      headVersion: 10,
      hasMoreOlder: true,
      nextBeforeVersion: 2,
      coverage: 'complete',
      oldestTrackedVersion: 2,
      suggestedCompare: {
        baseVersion: 7,
        targetVersion: 10,
        reason: 'last-section-edit',
        lastEditVersion: 8
      }
    })
    expect(parseHistoryStatelessPayload(successFrame)).toBeNull()

    const failedFrame = {
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1',
      beforeVersion: 2,
      response: null,
      error: 'history_failed',
      reason: 'unauthorized'
    }
    expect(parseHistorySectionTimelinePayload(failedFrame)).toMatchObject({
      error: 'history_failed',
      mode: 'section-timeline',
      tocId: 'h-1',
      beforeVersion: 2,
      reason: 'unauthorized'
    })
    expect(parseHistoryStatelessPayload(failedFrame)).toBeNull()
    expect(
      parseHistorySectionTimelinePayload({
        msg: 'history.response',
        type: 'history.section',
        mode: 'changed-toc',
        tocId: 'h-1'
      })
    ).toBeNull()
  })

  it('sends history.list and section-timeline in parallel on tick 0, preserves merged profiles, and applies Tier 1 since-changed', () => {
    const since = '2026-12-01T10:03:30.000Z'
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since,
        returnToHeadingChat: true
      }
    })

    controller.fetchList()
    expect(mem.sent).toHaveLength(2)
    expect(JSON.parse(mem.sent[0])).toMatchObject({ type: 'history.list', since })
    expect(JSON.parse(mem.sent[1])).toMatchObject({
      msg: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      since
    })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('loading')

    // Reply for a wrong tocId is discarded.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-other',
      since,
      headVersion: 10,
      entries: [makeTimelineEntry(9, 8)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {}
    })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('loading')

    // section-timeline arrives BEFORE history.list and merges off-page user-old profile.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      since,
      headVersion: 10,
      entries: [makeTimelineEntry(8, 6), makeTimelineEntry(6, 3)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {
        'user-old': {
          id: 'user-old',
          avatar_url: null,
          avatar_updated_at: null,
          full_name: 'Grace',
          display_name: 'Grace'
        }
      },
      suggestedCompare: {
        baseVersion: 3,
        targetVersion: 10,
        reason: 'since-changed'
      }
    })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('ready')
    expect(useHistoryStore.getState().profiles['user-old']?.display_name).toBe('Grace')
    // Active not yet loaded -> Compare has not fired prematurely.
    expect(useHistoryStore.getState().compare.active).toBe(false)

    // history.list lands second -> must preserve user-old profile merged from section-timeline.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      since,
      response: {
        versions: [makeItem(10), makeItem(8), makeItem(6), makeItem(3)],
        hasMore: false,
        profiles: {
          'user-a': {
            id: 'user-a',
            avatar_url: null,
            avatar_updated_at: null,
            full_name: 'Ada',
            display_name: 'Ada'
          }
        }
      }
    })
    expect(useHistoryStore.getState().profiles['user-old']?.display_name).toBe('Grace')
    expect(useHistoryStore.getState().profiles['user-a']?.display_name).toBe('Ada')

    // Head v10 watch lands -> Tier 1 auto-compare fires atomically: A=3 -> B=10 with since preserved.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 10,
      response: makeItem(10, encodeTinyYdoc('v10'))
    })

    const next = useHistoryStore.getState()
    expect(next.active?.version).toBe(10)
    expect(next.compare.active).toBe(true)
    expect(next.compare.pendingBaseVersion).toBe(3)
    expect(next.compare.since).toBe(since)
    expect(next.sectionScope.inspectedEditVersion).toBeNull()
    expect(next.pendingCompare).toBeNull()
    expect(next.returnToHeadingChat).toEqual({ documentId: 'doc-1', tocId: 'h-1' })

    controller.dispose()
  })

  it('applies Tier 2 last-section-edit keeping B = Head (so Restore stays hidden), and Tier 3 none with zero toast', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: null
    })

    controller.fetchList()
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: { versions: [makeItem(10), makeItem(7), makeItem(6)], hasMore: false }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 10,
      response: makeItem(10, encodeTinyYdoc('v10'))
    })
    // While section-timeline is still loading, Compare stays off.
    expect(useHistoryStore.getState().compare.active).toBe(false)

    // Tier 2 lands: newest section edit was v7 (beforeVersion: 6), Head is v10.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 10,
      entries: [makeTimelineEntry(7, 6)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {},
      suggestedCompare: {
        baseVersion: 6,
        targetVersion: 10,
        reason: 'last-section-edit',
        lastEditVersion: 7,
        lastEditAt: '2026-12-01T10:07:00.000Z'
      }
    })

    const tier2 = useHistoryStore.getState()
    expect(tier2.active?.version).toBe(10) // B stays Head -> isLatestVersion === true!
    expect(tier2.compare.active).toBe(true)
    expect(tier2.compare.pendingBaseVersion).toBe(6)
    expect(tier2.compare.since).toBeNull()
    expect(tier2.sectionScope.inspectedEditVersion).toBe(7)
    expect(tier2.sectionScope.lastEditVersion).toBe(7)
    expect(tier2.sectionScope.lastEditAt).toBe('2026-12-01T10:07:00.000Z')
    expect(toast.Error).not.toHaveBeenCalled()
    controller.dispose()

    // Tier 3 (`reason: 'none'`): stays cleanly at Head with Compare OFF and zero toast.
    const mem2 = createMemoryStatelessPort()
    const controller2 = createHistorySessionController({
      statelessPort: mem2.port,
      getDocumentId: () => 'doc-1'
    })
    useHistoryStore.setState(
      createInitialHistoryState({
        editor: makeFakeEditor(),
        sectionScope: { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: 'doc-1', tocId: 'h-1' },
        pendingCompare: null
      })
    )
    controller2.fetchList()
    mem2.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: { versions: [makeItem(10)], hasMore: false }
    })
    mem2.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 10,
      response: makeItem(10, encodeTinyYdoc('v10'))
    })
    mem2.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 10,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      suggestedCompare: { baseVersion: null, targetVersion: 10, reason: 'none' }
    })

    const tier3 = useHistoryStore.getState()
    expect(tier3.active?.version).toBe(10)
    expect(tier3.compare.active).toBe(false)
    expect(tier3.sectionScope.timelineStatus).toBe('ready')
    expect(tier3.sectionScope.sidebarFilter).toBe('all') // unprinted defaults to All versions
    expect(toast.Error).not.toHaveBeenCalled()
    expect(toast.Info).not.toHaveBeenCalled()
    controller2.dispose()
  })

  it('degrades cleanly to sidebarFilter=all on degraded reply or 10s timeout and falls back to anchor -> Head with zero toast', () => {
    const since = '2026-12-01T10:02:30.000Z'
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since
      }
    })

    controller.fetchList()
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      since,
      response: {
        versions: [makeItem(10), makeItem(9)],
        hasMore: true,
        nextBefore: 9,
        anchor: makeItem(2)
      }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 10,
      response: makeItem(10, encodeTinyYdoc('v10'))
    })
    // Before timeout, timeline is loading so anchor fallback waits.
    expect(useHistoryStore.getState().compare.active).toBe(false)

    // 10s timeout fires -> degrades to All versions AND falls back to anchor v2 -> Head v10!
    jest.advanceTimersByTime(SECTION_TIMELINE_TIMEOUT_MS)
    const afterTimeout = useHistoryStore.getState()
    expect(afterTimeout.sectionScope.timelineStatus).toBe('degraded')
    expect(afterTimeout.sectionScope.sidebarFilter).toBe('all')
    expect(afterTimeout.compare.active).toBe(true)
    expect(afterTimeout.compare.pendingBaseVersion).toBe(2)
    expect(afterTimeout.compare.since).toBe(since)
    expect(afterTimeout.pendingCompare).toBeNull()
    expect(toast.Error).not.toHaveBeenCalled()

    // Post-timeout silent document:saved refresh must NOT re-query a degraded section timeline,
    // and late pendingCompare sync must NOT resurrect a zombie 'loading' timeline.
    const sentBefore = mem.sent.length
    mem.emitMessage({ msg: 'document:saved', documentId: 'doc-1', version: 11 })
    jest.advanceTimersByTime(2000)
    const timelineAfterDegraded = mem.sent
      .slice(sentBefore)
      .map((raw) => JSON.parse(raw))
      .filter((m) => m.mode === 'section-timeline')
    expect(timelineAfterDegraded).toHaveLength(0)

    useHistoryStore.setState({
      pendingCompare: {
        kind: 'section',
        documentId: 'doc-1',
        tocId: 'h-1',
        since: '2026-12-01T10:03:00.000Z'
      }
    })
    controller.syncPendingCompare()
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('degraded')

    controller.dispose()
  })

  it('skips smart auto-compare completely when URL carries explicit version=<n>', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1&version=4')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1'
      },
      pendingCompare: null
    })

    controller.fetchList()
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: { versions: [makeItem(10), makeItem(7), makeItem(4)], hasMore: false }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 4,
      response: makeItem(4, encodeTinyYdoc('v4'))
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 10,
      entries: [makeTimelineEntry(7, 6), makeTimelineEntry(4, 3)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {},
      suggestedCompare: {
        baseVersion: 6,
        targetVersion: 10,
        reason: 'last-section-edit',
        lastEditVersion: 7,
        lastEditAt: '2026-12-01T10:07:00.000Z'
      }
    })

    const next = useHistoryStore.getState()
    expect(next.active?.version).toBe(4)
    expect(next.compare.active).toBe(false)
    expect(next.sectionScope.timelineEntries.map((e) => e.version)).toEqual([7, 4])

    controller.dispose()
  })

  it('enforces Edit Log click semantics (inspectSectionEdit) for Compare ON/OFF, newest edit on Head, birth edit, and section-aware toggle', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v10 = makeItem(10, encodeTinyYdoc('v10'))
    const v7Entry = makeTimelineEntry(7, 6)
    const v4Entry = makeTimelineEntry(4, 3)
    const v1Birth = makeTimelineEntry(1, null, { changeKind: 'added' })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      list: [
        v10,
        makeItem(9),
        makeItem(8),
        makeItem(7),
        makeItem(6),
        makeItem(4),
        makeItem(3),
        makeItem(1)
      ],
      active: v10,
      appliedVersion: 10,
      loading: false,
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: makeItem(3, encodeTinyYdoc('v3')),
        since: '2026-12-01T10:03:00.000Z'
      },
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        coverage: 'complete',
        timelineEntries: [v7Entry, v4Entry, v1Birth],
        lastEditVersion: 7,
        lastEditAt: v7Entry.createdAt,
        suggestedCompare: {
          baseVersion: 6,
          targetVersion: 10,
          reason: 'last-section-edit',
          lastEditVersion: 7,
          lastEditAt: v7Entry.createdAt
        }
      }
    })

    // 1. Compare ON + clicking newest section edit (v7) while on Head (v10) keeps B = Head (v10) and sets A = 6!
    controller.inspectSectionEdit(v7Entry)
    let state = useHistoryStore.getState()
    expect(state.active?.version).toBe(10)
    expect(state.pendingWatchVersion).toBeNull()
    expect(state.compare.active).toBe(true)
    expect(state.compare.pendingBaseVersion).toBe(6)
    expect(state.compare.since).toBeNull()
    expect(state.sectionScope.inspectedEditVersion).toBe(7)
    // Canonical lastEditVersion/lastEditAt remain anchored to server timeline reply.
    expect(state.sectionScope.lastEditVersion).toBe(7)
    expect(state.sectionScope.lastEditAt).toBe(v7Entry.createdAt)

    // 2. Compare ON + clicking older edit v4 (beforeVersion: 3) sets B = 4 AND A = 3 without overwriting canonical lastEditVersion!
    controller.inspectSectionEdit(v4Entry)
    state = useHistoryStore.getState()
    expect(state.pendingWatchVersion).toBe(4)
    expect(state.compare.active).toBe(true)
    expect(state.compare.pendingBaseVersion).toBe(3)
    expect(state.compare.since).toBeNull()
    expect(state.sectionScope.inspectedEditVersion).toBe(4)
    expect(state.sectionScope.lastEditVersion).toBe(7)
    expect(state.sectionScope.lastEditAt).toBe(v7Entry.createdAt)

    // Deliver v4 & v3 so active becomes v4, base becomes v3.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      response: makeItem(3, encodeTinyYdoc('v3'))
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 4,
      response: makeItem(4, encodeTinyYdoc('v4'))
    })
    expect(useHistoryStore.getState().active?.version).toBe(4)
    expect(useHistoryStore.getState().compare.baseItem?.version).toBe(3)

    // 3. Compare ON + clicking v1 birth edit (beforeVersion: null) watches v1 cleanly and exits Compare!
    controller.inspectSectionEdit(v1Birth)
    state = useHistoryStore.getState()
    expect(state.compare.active).toBe(false)
    expect(state.pendingWatchVersion).toBe(1)
    expect(state.sectionScope.inspectedEditVersion).toBe(1)

    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 1,
      response: makeItem(1, encodeTinyYdoc('v1'))
    })
    expect(useHistoryStore.getState().active?.version).toBe(1)
    // On v1 birth edit with no beforeVersion, section-aware compare toggle cannot compare against a neighbor.
    expect(
      resolveCompareToggleTarget({
        activeVersion: 1,
        list: useHistoryStore.getState().list,
        sectionScope: useHistoryStore.getState().sectionScope
      })
    ).toBeNull()

    // 4. Compare OFF + clicking v4 watches v4 cleanly without turning Compare back ON.
    controller.inspectSectionEdit(v4Entry)
    state = useHistoryStore.getState()
    expect(state.compare.active).toBe(false)
    expect(state.active?.version).toBe(4) // served from cache!
    expect(state.sectionScope.inspectedEditVersion).toBe(4)

    // 5. Section-aware compare toggle on v4 uses timeline entry beforeVersion (3), not unrelated neighbor.
    controller.compare({ kind: 'toggle' })
    state = useHistoryStore.getState()
    expect(state.compare.active).toBe(true)
    expect(state.compare.baseItem?.version).toBe(3) // served from cache!

    controller.dispose()
  })

  it('paginates older section edits with dedup and preserves loaded pages during debounced document:saved silent refresh', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      list: [makeItem(100), makeItem(99)],
      active: makeItem(100),
      appliedVersion: 100,
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        coverage: 'complete',
        timelineEntries: [makeTimelineEntry(95, 94), makeTimelineEntry(60, 59)],
        timelineHasMore: true,
        timelineNextBefore: 50,
        oldestTrackedVersion: 50
      }
    })

    // Load older page (beforeVersion: 50); second duplicate press while pending sends nothing.
    controller.loadOlderSectionEdits()
    controller.loadOlderSectionEdits()
    expect(mem.sent).toHaveLength(1)
    expect(JSON.parse(mem.sent[0])).toMatchObject({
      msg: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1',
      beforeVersion: 50
    })

    // Stale beforeVersion reply is ignored.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      beforeVersion: 40,
      headVersion: 100,
      entries: [makeTimelineEntry(12, 11)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {}
    })
    expect(useHistoryStore.getState().sectionScope.timelinePendingBefore).toBe(50)

    // Matching page-2 reply merges & dedupes descending and updates coverage/oldestTrackedVersion.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      beforeVersion: 50,
      headVersion: 100,
      entries: [makeTimelineEntry(60, 59), makeTimelineEntry(20, 19)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'partial-unprinted',
      oldestTrackedVersion: 15,
      profiles: {}
    })
    expect(useHistoryStore.getState().sectionScope.timelineEntries.map((e) => e.version)).toEqual([
      95, 60, 20
    ])
    expect(useHistoryStore.getState().sectionScope.coverage).toBe('partial-unprinted')
    expect(useHistoryStore.getState().sectionScope.oldestTrackedVersion).toBe(15)

    // Live document:saved triggers debounced silent refresh for BOTH history.list and section-timeline,
    // prepending v101 while preserving paged-in v20 and never jumping active/sidebarFilter.
    controller.setSectionSidebarFilter('section')
    mem.emitMessage({ msg: 'document:saved', documentId: 'doc-1', version: 101 })
    jest.advanceTimersByTime(2000)
    expect(mem.sent).toHaveLength(3)
    expect(JSON.parse(mem.sent[1])).toMatchObject({ type: 'history.list' })
    expect(JSON.parse(mem.sent[2])).toMatchObject({
      msg: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1'
    })

    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 101,
      entries: [makeTimelineEntry(101, 100), makeTimelineEntry(95, 94), makeTimelineEntry(60, 59)],
      hasMoreOlder: true,
      nextBeforeVersion: 51,
      coverage: 'complete',
      oldestTrackedVersion: 51,
      profiles: {}
    })
    const afterSilent = useHistoryStore.getState()
    expect(afterSilent.sectionScope.timelineEntries.map((e) => e.version)).toEqual([
      101, 95, 60, 20
    ])
    expect(afterSilent.active?.version).toBe(100)
    expect(afterSilent.sectionScope.sidebarFilter).toBe('section')

    controller.dispose()
  })

  it('never stamps isLatest on an older section edit when headVersion is newer, and resolves off-page version metadata & canCompare for rows 51-100', () => {
    const oldSectionEdit: SectionTimelineEntry = {
      version: 35,
      beforeVersion: 34,
      createdAt: '2026-11-28T10:00:00.000Z',
      commitMessage: 'Section milestone',
      trigger: 'api',
      triggeredBy: 'user-old',
      contributors: ['user-old'],
      changeKind: 'edited'
    }

    // groupSessionsByDay with headVersion=100 must NOT stamp isLatest: true on v35.
    const groupedWithHead = groupSessionsByDay(
      [
        { version: 35, createdAt: oldSectionEdit.createdAt },
        { version: 10, createdAt: '2026-11-25T10:00:00.000Z' }
      ],
      100
    )
    const allSessions = Object.values(groupedWithHead).flat()
    expect(allSessions.length).toBeGreaterThan(0)
    expect(allSessions.every((session) => session.isLatest === false)).toBe(true)

    // When the head version (100) IS present, only its session gets isLatest: true.
    const groupedContainingHead = groupSessionsByDay(
      [
        { version: 100, createdAt: '2026-12-01T10:00:00.000Z' },
        { version: 35, createdAt: oldSectionEdit.createdAt }
      ],
      100
    )
    const sessionsWithHead = Object.values(groupedContainingHead).flat()
    expect(sessionsWithHead.find((s) => s.versions.some((v) => v.version === 100))?.isLatest).toBe(
      true
    )
    expect(sessionsWithHead.find((s) => s.versions.some((v) => v.version === 35))?.isLatest).toBe(
      false
    )

    // Off-page active version (v35 outside list's 50 rows 100..51) resolves full metadata via useGetVersionInfo.
    const top50List: HistoryItem[] = Array.from({ length: 50 }, (_, idx) => ({
      version: 100 - idx,
      createdAt: `2026-12-01T10:${String(59 - idx).padStart(2, '0')}:00.000Z`
    }))
    const watchedOffPage: HistoryItem = {
      version: 35,
      createdAt: oldSectionEdit.createdAt,
      data: 'encoded'
    }

    useHistoryStore.setState({
      list: top50List,
      active: watchedOffPage,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        coverage: 'complete',
        timelineEntries: [oldSectionEdit]
      }
    })

    const resolved = resolveVersionMetadata(watchedOffPage, top50List, [oldSectionEdit])
    expect(resolved).toMatchObject({
      version: 35,
      createdAt: oldSectionEdit.createdAt,
      commitMessage: 'Section milestone',
      trigger: 'api',
      triggeredBy: 'user-old',
      contributors: ['user-old']
    })

    const { result, unmount } = renderHook(() => useGetVersionInfo())
    expect(result.current).toMatchObject({
      version: 35,
      createdAt: oldSectionEdit.createdAt,
      trigger: 'api',
      isLatestVersion: false
    })
    unmount()

    // Toolbar canCompare stays enabled on off-page v35 because timelineEntries has beforeVersion=34.
    const toggleTarget = resolveCompareToggleTarget({
      activeVersion: 35,
      list: top50List,
      sectionScope: useHistoryStore.getState().sectionScope
    })
    expect(toggleTarget).toMatchObject({ baseVersion: 34, inspectedEditVersion: 35 })
  })

  it('defers cold-reload section-timeline until resolveLastLeft settles (1 RPC, 0 double-send), drops stale replies, and handles v2 -> uncached v3 inspectSectionEdit', async () => {
    const resolvedSince = '2026-12-01T10:02:00.000Z'
    let resolveLastLeft!: (res: { lastLeft: string | null; error: boolean }) => void
    jest.spyOn(sectionChanges, 'resolveLastLeft').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLastLeft = resolve
        })
    )
    useAuthStore.setState({ profile: { id: 'user-1' } as never, loading: false })

    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: 'doc-1', tocId: 'h-1' },
      pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-1', since: null }
    })

    // Tick 0 sends ONLY history.list while signed-in cold-reload awaits resolveLastLeft (no wasted no-since send!).
    controller.fetchList()
    expect(mem.sent).toHaveLength(1)
    expect(JSON.parse(mem.sent[0])).toMatchObject({ type: 'history.list' })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('loading')

    // List + Head v5 land.
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: { versions: [makeItem(5), makeItem(3), makeItem(2), makeItem(1)], hasMore: false }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 5,
      response: makeItem(5, encodeTinyYdoc('v5'))
    })

    // Now resolveLastLeft resolves async -> triggers single page-1 section-timeline WITH since.
    resolveLastLeft({ lastLeft: resolvedSince, error: false })
    await flushMicrotasks()
    expect(mem.sent).toHaveLength(3) // list, watch(5), timeline(with since)
    expect(JSON.parse(mem.sent[2])).toMatchObject({
      msg: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1',
      since: resolvedSince
    })

    // Stale no-since reply arrives out of order -> MUST be ignored!
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 5,
      entries: [makeTimelineEntry(5, 4)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {},
      suggestedCompare: {
        baseVersion: 4,
        targetVersion: 5,
        reason: 'last-section-edit',
        lastEditVersion: 5,
        lastEditAt: '2026-12-01T10:05:00.000Z'
      }
    })
    expect(useHistoryStore.getState().compare.active).toBe(false)
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('loading')

    // With-since reply lands -> commits Tier 1 since-changed cleanly (A=2 -> B=5).
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      since: resolvedSince,
      headVersion: 5,
      entries: [makeTimelineEntry(3, 2), makeTimelineEntry(2, 1)],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'complete',
      oldestTrackedVersion: 1,
      profiles: {},
      suggestedCompare: {
        baseVersion: 2,
        targetVersion: 5,
        reason: 'since-changed'
      }
    })
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(2)
    expect(useHistoryStore.getState().compare.since).toBe(resolvedSince)

    // Toggling Compare OFF then ON again preserves settledTimelineSince for since-changed!
    controller.compare({ kind: 'toggle' })
    controller.compare({ kind: 'toggle' })
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.since).toBe(resolvedSince)

    // Deliver v2 into cache, then inspect v2 (B=2, A=1), then click uncached v3 (beforeVersion=2):
    // enterCompare(2) MUST succeed even though stale active.version is still 2 while pendingWatchVersion is 3!
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 2,
      response: makeItem(2, encodeTinyYdoc('v2'))
    })
    controller.inspectSectionEdit(makeTimelineEntry(2, 1))
    expect(useHistoryStore.getState().active?.version).toBe(2) // cache hit!

    controller.inspectSectionEdit(makeTimelineEntry(3, 2))
    const afterStepUp = useHistoryStore.getState()
    expect(afterStepUp.pendingWatchVersion).toBe(3)
    expect(afterStepUp.compare.active).toBe(true)
    expect(afterStepUp.compare.baseItem?.version).toBe(2) // cache hit for A=2 while B=3 loads!
    expect(afterStepUp.compare.pendingBaseVersion).toBeNull()

    controller.dispose()
  })

  it('fetches off-page since anchor in degraded fallback instead of diffing list[49] and stays clean with zero toast on exhaustion', () => {
    const since = '2026-12-01T08:00:00.000Z'
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const top2 = [makeItem(100), makeItem(99)]
    useHistoryStore.setState({
      editor: makeFakeEditor(),
      list: top2,
      active: top2[0],
      appliedVersion: 100,
      loading: false,
      pagination: { hasMore: true, nextBefore: 99, pendingOlderBefore: null },
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'degraded',
        sidebarFilter: 'all'
      },
      pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-1', since }
    })

    // First resolve schedules off-page anchor fetch instead of comparing list[last] (v99).
    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().compare.active).toBe(false)
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    expect(mem.sent).toHaveLength(1)
    expect(JSON.parse(mem.sent[0])).toMatchObject({ type: 'history.list', since })

    // Anchor v12 arrives -> resolves cleanly to v12 -> v100!
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      since,
      response: {
        versions: top2,
        hasMore: true,
        nextBefore: 99,
        anchor: { version: 12, createdAt: '2026-12-01T07:55:00.000Z' }
      }
    })
    controller.resolvePendingCompare()
    const afterAnchor = useHistoryStore.getState()
    expect(afterAnchor.compare.active).toBe(true)
    expect(afterAnchor.compare.pendingBaseVersion).toBe(12)
    expect(afterAnchor.compare.since).toBe(since)
    expect(afterAnchor.pendingCompare).toBeNull()
    controller.dispose()

    // Exhausted degraded anchor retries -> stays cleanly at Head with Compare OFF and zero toast.
    const mem2 = createMemoryStatelessPort()
    const controller2 = createHistorySessionController({
      statelessPort: mem2.port,
      getDocumentId: () => 'doc-1'
    })
    useHistoryStore.setState(
      createInitialHistoryState({
        editor: makeFakeEditor(),
        list: top2,
        active: top2[0],
        appliedVersion: 100,
        loading: false,
        pagination: { hasMore: true, nextBefore: 99, pendingOlderBefore: null },
        sectionScope: {
          ...INITIAL_HISTORY_SECTION_SCOPE,
          documentId: 'doc-1',
          tocId: 'h-1',
          timelineStatus: 'degraded',
          sidebarFilter: 'all'
        },
        pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-1', since }
      })
    )
    controller2.resolvePendingCompare()
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    useHistoryStore.setState({ silentListRefresh: false })
    controller2.resolvePendingCompare()
    jest.advanceTimersByTime(HISTORY_LIST_GAP_MS)
    useHistoryStore.setState({ silentListRefresh: false })
    controller2.resolvePendingCompare()

    const listSends = mem2.sent
      .map((raw) => JSON.parse(raw))
      .filter((m) => m.type === 'history.list')
    expect(listSends).toHaveLength(2)
    // Even after off-page `since` anchor retries exhaust, multi-version docs activate
    // Compare against the previous snapshot (`since: null`) so the user can pick any version.
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(99)
    expect(useHistoryStore.getState().compare.since).toBeNull()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    expect(toast.Error).not.toHaveBeenCalled()
    controller2.dispose()
  })

  it('auto-compares anchor -> Head when a descendant is in changedTocIds and activates previous-snapshot Compare on untouched multi-version parents', () => {
    const schema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        paragraph: { group: 'block', content: 'inline*' },
        heading: {
          group: 'block',
          content: 'inline*',
          attrs: { level: { default: 1 }, 'toc-id': { default: null } }
        },
        text: { group: 'inline' }
      }
    })
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 1, 'toc-id': 'h-parent' }, [schema.text('Parent')]),
      schema.node('paragraph', null, [schema.text('Intro')]),
      schema.node('heading', { level: 2, 'toc-id': 'h-child' }, [schema.text('Child')]),
      schema.node('paragraph', null, [schema.text('Child body')]),
      schema.node('heading', { level: 1, 'toc-id': 'h-sibling' }, [schema.text('Sibling')])
    ])
    const lookup = lookupUniqueSectionRanges(doc, 'h-parent')
    expect(lookup.status).toBe('found')
    if (lookup.status === 'found') {
      expect(collectDescendantHeadingTocIds(doc, lookup.ranges)).toEqual(['h-child'])
    }

    const editorWithDoc = {
      isDestroyed: false,
      state: { doc },
      commands: { setContent: jest.fn() }
    } as never
    const since = '2026-12-01T10:02:30.000Z'

    // Child heading is in changedTocIds while parent suggestedCompare is 'none' -> auto-compares anchor (v2) -> Head (v5).
    useSectionChanges.setState({ changedTocIds: new Set(['h-child']) })
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })
    useHistoryStore.setState({
      editor: editorWithDoc,
      list: [makeItem(5), makeItem(2)],
      active: makeItem(5),
      appliedVersion: 5,
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-parent',
        timelineStatus: 'ready',
        coverage: 'complete',
        suggestedCompare: { baseVersion: null, targetVersion: 5, reason: 'none' }
      },
      pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-parent', since }
    })

    controller.resolvePendingCompare()
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(2)
    expect(useHistoryStore.getState().compare.since).toBe(since)
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    controller.dispose()

    // Sibling changed (not descendant) on multi-version doc -> activates Compare against
    // previous snapshot with `since: null` (never falsely claiming "Changed since you left").
    useSectionChanges.setState({ changedTocIds: new Set(['h-sibling']) })
    const mem2 = createMemoryStatelessPort()
    const controller2 = createHistorySessionController({
      statelessPort: mem2.port,
      getDocumentId: () => 'doc-1'
    })
    useHistoryStore.setState(
      createInitialHistoryState({
        editor: editorWithDoc,
        list: [makeItem(5), makeItem(2)],
        active: makeItem(5),
        appliedVersion: 5,
        loading: false,
        sectionScope: {
          ...INITIAL_HISTORY_SECTION_SCOPE,
          documentId: 'doc-1',
          tocId: 'h-parent',
          timelineStatus: 'ready',
          coverage: 'complete',
          suggestedCompare: { baseVersion: null, targetVersion: 5, reason: 'none' }
        },
        pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-parent', since }
      })
    )
    controller2.resolvePendingCompare()
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(2)
    expect(useHistoryStore.getState().compare.since).toBeNull()
    expect(useHistoryStore.getState().pendingCompare).toBeNull()
    controller2.dispose()
  })

  it('defaults partial-unprinted 0-entry sections to All versions and activates Compare against previous snapshot so snapshots can be diffed immediately', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: 'doc-1', tocId: 'h-1' },
      pendingCompare: null
    })

    controller.fetchList()
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.list',
      response: { versions: [makeItem(10), makeItem(9), makeItem(5)], hasMore: false }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 10,
      response: makeItem(10, encodeTinyYdoc('v10'))
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 10,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'partial-unprinted',
      oldestTrackedVersion: 10,
      profiles: {},
      suggestedCompare: { baseVersion: null, targetVersion: 10, reason: 'none' }
    })

    const landed = useHistoryStore.getState()
    expect(landed.sectionScope.sidebarFilter).toBe('all')
    expect(landed.active?.version).toBe(10)
    expect(landed.compare.active).toBe(true)
    expect(landed.compare.pendingBaseVersion).toBe(9)
    expect(landed.compare.since).toBeNull()

    // Clicking any older snapshot in All versions immediately picks it as Compare base A.
    controller.compare({ kind: 'pick-base', version: 5 })
    expect(useHistoryStore.getState().compare.active).toBe(true)
    expect(useHistoryStore.getState().compare.pendingBaseVersion).toBe(5)
    expect(useHistoryStore.getState().active?.version).toBe(10)

    controller.dispose()
  })

  it('retries degraded page-1 once after auth-aware cooldown (550ms signed-in, 1550ms anon) and handles cold-reload lastLeft=null deferral', async () => {
    // 1. Signed-out anon cooldown retry: 1550ms delay, strictly capped at 1 retry.
    const memAnon = createMemoryStatelessPort()
    const ctrlAnon = createHistorySessionController({
      statelessPort: memAnon.port,
      getDocumentId: () => 'doc-1',
      getAuthState: () => ({ isSignedIn: false, loading: false })
    })
    useHistoryStore.setState({
      editor: makeFakeEditor(),
      sectionScope: { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: 'doc-1', tocId: 'h-1' }
    })
    ctrlAnon.fetchList()
    expect(memAnon.sent).toHaveLength(2)

    // First degraded reply schedules 1 retry after 1550ms.
    memAnon.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: null,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      degraded: true
    })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('loading')
    jest.advanceTimersByTime(SECTION_TIMELINE_RETRY_SIGNED_IN_MS)
    expect(memAnon.sent).toHaveLength(2) // Not yet for anon!
    jest.advanceTimersByTime(SECTION_TIMELINE_RETRY_ANON_MS - SECTION_TIMELINE_RETRY_SIGNED_IN_MS)
    expect(memAnon.sent).toHaveLength(3)

    // Second degraded reply does NOT retry again -> degrades to sidebarFilter='all'.
    memAnon.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: null,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      degraded: true
    })
    expect(useHistoryStore.getState().sectionScope.timelineStatus).toBe('degraded')
    expect(useHistoryStore.getState().sectionScope.sidebarFilter).toBe('all')
    ctrlAnon.dispose()

    // 2. Signed-in cooldown retry uses 550ms + cold-reload lastLeft=null flushes deferred timeline once.
    const memIn = createMemoryStatelessPort()
    const ctrlIn = createHistorySessionController({
      statelessPort: memIn.port,
      getDocumentId: () => 'doc-1',
      getAuthState: () => ({ isSignedIn: true, loading: false })
    })
    useAuthStore.setState({ profile: { id: 'user-1' } as never, loading: false })
    jest
      .spyOn(sectionChanges, 'resolveLastLeft')
      .mockResolvedValueOnce({ lastLeft: null, error: false })
    useHistoryStore.setState(
      createInitialHistoryState({
        editor: makeFakeEditor(),
        sectionScope: { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: 'doc-1', tocId: 'h-1' },
        pendingCompare: { kind: 'section', documentId: 'doc-1', tocId: 'h-1', since: null }
      })
    )
    ctrlIn.fetchList()
    // Deferred during resolveLastLeft -> only history.list sent so far.
    expect(memIn.sent).toHaveLength(1)
    await flushMicrotasks()
    // lastLeft=null flushed deferred timeline ONCE without since!
    expect(memIn.sent).toHaveLength(2)
    expect(JSON.parse(memIn.sent[1])).toMatchObject({
      msg: 'history.section',
      mode: 'section-timeline',
      tocId: 'h-1'
    })
    expect(JSON.parse(memIn.sent[1])).not.toHaveProperty('since')

    memIn.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: null,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      degraded: true
    })
    jest.advanceTimersByTime(SECTION_TIMELINE_RETRY_SIGNED_IN_MS)
    expect(memIn.sent).toHaveLength(3)
    ctrlIn.dispose()
  })

  it('guards silent document:saved against in-flight page 1, preserves empty page-2 exhaustion, and resets cleanly across >100-save gaps', () => {
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    // 1. In-flight non-silent page-1 timeline MUST NOT be clobbered by document:saved silent refresh.
    useHistoryStore.setState({
      editor: makeFakeEditor(),
      list: [makeItem(10)],
      active: makeItem(10),
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'loading'
      }
    })
    mem.emitMessage({ msg: 'document:saved', documentId: 'doc-1', version: 11 })
    jest.advanceTimersByTime(2000)
    // Only history.list sent; section-timeline was NOT sent while timelineStatus === 'loading'.
    expect(mem.sent).toHaveLength(1)
    expect(JSON.parse(mem.sent[0])).toMatchObject({ type: 'history.list' })

    // 2. Empty page-2 exhaustion (`oldestTrackedVersion: 1`, `timelineHasMore: false`) survives silent refresh.
    useHistoryStore.setState({
      silentListRefresh: false,
      list: [makeItem(100)],
      active: makeItem(100),
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        timelineHeadVersion: 100,
        timelineEntries: [makeTimelineEntry(95, 94)],
        timelineHasMore: false,
        timelineNextBefore: null,
        coverage: 'complete',
        oldestTrackedVersion: 1
      }
    })
    mem.emitMessage({ msg: 'document:saved', documentId: 'doc-1', version: 101 })
    jest.advanceTimersByTime(2000)
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 101,
      entries: [makeTimelineEntry(101, 100), makeTimelineEntry(95, 94)],
      hasMoreOlder: true,
      nextBeforeVersion: 51,
      coverage: 'complete',
      oldestTrackedVersion: 51,
      profiles: {}
    })
    expect(useHistoryStore.getState().sectionScope.timelineHasMore).toBe(false)
    expect(useHistoryStore.getState().sectionScope.oldestTrackedVersion).toBe(1)
    expect(useHistoryStore.getState().sectionScope.timelineHeadVersion).toBe(101)

    // 3. >100-save gap (`newFloor = 150 > prevHead = 101`): resets cleanly to fresh page 1.
    useHistoryStore.setState({ silentListRefresh: false })
    mem.emitMessage({ msg: 'document:saved', documentId: 'doc-1', version: 250 })
    jest.advanceTimersByTime(2000)
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.section',
      mode: 'section-timeline',
      documentId: 'doc-1',
      tocId: 'h-1',
      headVersion: 250,
      entries: [makeTimelineEntry(240, 239)],
      hasMoreOlder: true,
      nextBeforeVersion: 150,
      coverage: 'complete',
      oldestTrackedVersion: 150,
      profiles: {}
    })
    const afterGap = useHistoryStore.getState().sectionScope
    expect(afterGap.timelineEntries.map((e) => e.version)).toEqual([240])
    expect(afterGap.timelineHasMore).toBe(true)
    expect(afterGap.timelineNextBefore).toBe(150)
    expect(afterGap.oldestTrackedVersion).toBe(150)
    expect(afterGap.timelineHeadVersion).toBe(250)

    controller.dispose()
  })

  it('recovers cleanly on partial inspectSectionEdit failure and rate-limited A vs B slots', () => {
    window.history.replaceState(null, '', '/doc-1#history?section=h-1&version=10')
    const mem = createMemoryStatelessPort()
    const controller = createHistorySessionController({
      statelessPort: mem.port,
      getDocumentId: () => 'doc-1'
    })

    const v10 = makeItem(10, encodeTinyYdoc('v10'))
    const v4Entry = makeTimelineEntry(4, 3)
    const v6Entry = makeTimelineEntry(6, 5)
    useHistoryStore.setState({
      editor: makeFakeEditor(),
      list: [v10, makeItem(6), makeItem(5), makeItem(4), makeItem(3)],
      active: v10,
      appliedVersion: 10,
      loading: false,
      compare: { ...useHistoryStore.getState().compare, active: true, baseItem: makeItem(9) },
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        timelineStatus: 'ready',
        coverage: 'complete',
        timelineEntries: [v6Entry, v4Entry]
      }
    })

    // 1. Rate-limited on A (v3) only: leaves B (v4), inspectedEditVersion, and URL hash intact!
    controller.inspectSectionEdit(v4Entry)
    expect(window.location.hash).toBe('#history?section=h-1&version=4')
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 3,
      error: 'history_failed',
      reason: 'rate-limited'
    })
    let s = useHistoryStore.getState()
    expect(s.pendingWatchVersion).toBe(4)
    expect(s.sectionScope.inspectedEditVersion).toBe(4)
    expect(s.compare.active).toBe(false)
    expect(window.location.hash).toBe('#history?section=h-1&version=4')

    // 2. Rate-limited on B (v4) during inspectSectionEdit: clears pendingWatchVersion, inspectedEditVersion, compare, and restores URL to active (v10)!
    useHistoryStore.setState({
      compare: { ...s.compare, active: true, pendingBaseVersion: 3 }
    })
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 4,
      error: 'history_failed',
      reason: 'rate-limited'
    })
    s = useHistoryStore.getState()
    expect(s.pendingWatchVersion).toBeNull()
    expect(s.sectionScope.inspectedEditVersion).toBeNull()
    expect(s.compare.active).toBe(false)
    expect(window.location.hash).toBe('#history?section=h-1&version=10')

    // 3. Non-rate-limited watch failure on older edit B (v4): recoverAfterWatchFailure clears inspectedEditVersion, resets compare, and syncs recovery URL!
    useHistoryStore.setState({
      compare: { ...s.compare, active: true, baseItem: makeItem(9) }
    })
    controller.inspectSectionEdit(v4Entry)
    expect(window.location.hash).toBe('#history?section=h-1&version=4')
    mem.emitMessage({
      msg: 'history.response',
      type: 'history.watch',
      version: 4,
      error: 'history_failed'
    })
    s = useHistoryStore.getState()
    expect(s.sectionScope.inspectedEditVersion).toBeNull()
    expect(s.compare.active).toBe(false)
    expect(window.location.hash).toBe('#history?section=h-1&version=10')

    controller.dispose()
  })

  it('unlocks desktop resolveCompareToggleTarget for sidebarFilter=all, hasSubheadings, and pre-tracking versions while guarding idle/loading', () => {
    const list = [makeItem(20), makeItem(19), makeItem(10), makeItem(9)]
    const baseScope = {
      tocId: 'h-1',
      sidebarFilter: 'section' as const,
      hasSubheadings: false,
      timelineStatus: 'ready' as const,
      coverage: 'complete' as const,
      oldestTrackedVersion: 15,
      timelineEntries: [] as SectionTimelineEntry[],
      suggestedCompare: null
    }

    // Idle / loading stays locked.
    expect(
      resolveCompareToggleTarget({
        activeVersion: 20,
        list,
        sectionScope: { ...baseScope, timelineStatus: 'idle' }
      })
    ).toBeNull()
    expect(
      resolveCompareToggleTarget({
        activeVersion: 20,
        list,
        sectionScope: { ...baseScope, timelineStatus: 'loading' }
      })
    ).toBeNull()

    // Ready + section filter + no subheadings + 0 edits -> locked.
    expect(
      resolveCompareToggleTarget({ activeVersion: 20, list, sectionScope: baseScope })
    ).toBeNull()

    // Unlocked when sidebarFilter === 'all'.
    expect(
      resolveCompareToggleTarget({
        activeVersion: 20,
        list,
        sectionScope: { ...baseScope, sidebarFilter: 'all' }
      })
    ).toEqual({ baseVersion: 19 })

    // Unlocked when hasSubheadings === true.
    expect(
      resolveCompareToggleTarget({
        activeVersion: 20,
        list,
        sectionScope: { ...baseScope, hasSubheadings: true }
      })
    ).toEqual({ baseVersion: 19 })

    // Unlocked when viewing pre-tracking version in partial-unprinted (`activeVersion < oldestTrackedVersion`).
    expect(
      resolveCompareToggleTarget({
        activeVersion: 10,
        list,
        sectionScope: { ...baseScope, coverage: 'partial-unprinted', oldestTrackedVersion: 15 }
      })
    ).toEqual({ baseVersion: 9 })
  })

  it('HistoryCompareBanner jumps View last version to beforeVersion across pre-Head removals and re-add/remove cycles, holds loading copy, and labels pick-base ranges accurately', () => {
    const watchSpy = jest.spyOn(historySession, 'watch').mockImplementation(() => {})

    // 1. Removed at v8 (beforeVersion: 7), Head is v10 -> banner shows "Removed …" and "View last version" watches v7!
    useHistoryStore.setState({
      list: [makeItem(10), makeItem(9), makeItem(8), makeItem(7)],
      active: makeItem(10),
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Notes',
        sectionStatus: 'not-in-active',
        timelineStatus: 'ready',
        timelineEntries: [makeTimelineEntry(8, 7, { changeKind: 'removed' })],
        lastEditVersion: 8,
        lastEditAt: '2026-12-01T10:08:00.000Z'
      }
    })
    const view1 = render(React.createElement(HistoryCompareBanner))
    expect(view1.getByText(/Removed/)).toBeTruthy()
    fireEvent.click(view1.getByRole('button', { name: 'View last version' }))
    expect(watchSpy).toHaveBeenCalledWith(7)
    view1.unmount()

    // 2. Removed at v5 (beforeVersion: 4), re-added at v8, Head is v10:
    //    Viewing v1 (pre-creation) -> "Not in this version" (NOT v5 removal!), and "View last version" watches v8!
    watchSpy.mockClear()
    useHistoryStore.setState({
      list: [makeItem(10), makeItem(8), makeItem(5), makeItem(4), makeItem(1)],
      active: makeItem(1),
      loading: false,
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Notes',
        sectionStatus: 'not-in-active',
        timelineStatus: 'ready',
        timelineEntries: [
          makeTimelineEntry(8, 7, { changeKind: 'added' }),
          makeTimelineEntry(5, 4, { changeKind: 'removed' })
        ],
        lastEditVersion: 8,
        lastEditAt: '2026-12-01T10:08:00.000Z'
      }
    })
    const view2 = render(React.createElement(HistoryCompareBanner))
    expect(view2.getByText('Not in this version')).toBeTruthy()
    fireEvent.click(view2.getByRole('button', { name: 'View last version' }))
    expect(watchSpy).toHaveBeenCalledWith(8)
    view2.unmount()

    // 3. Viewing v5 (the removed edit itself) -> "Removed …" and "View last version" watches v4!
    watchSpy.mockClear()
    useHistoryStore.setState({ active: makeItem(5) })
    const view3 = render(React.createElement(HistoryCompareBanner))
    expect(view3.getByText(/Removed/)).toBeTruthy()
    fireEvent.click(view3.getByRole('button', { name: 'View last version' }))
    expect(watchSpy).toHaveBeenCalledWith(4)
    view3.unmount()

    // 4. Arbitrary pick-base range at Head (inspectedEditVersion === null, compareSince === null) renders "Changed in this range", NOT "Last edited …"!
    useHistoryStore.setState({
      list: [makeItem(10), makeItem(4)],
      active: makeItem(10),
      loading: false,
      compare: {
        ...useHistoryStore.getState().compare,
        active: true,
        baseItem: makeItem(4),
        pendingBaseVersion: null,
        since: null
      },
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Notes',
        sectionStatus: 'changed',
        timelineStatus: 'ready',
        inspectedEditVersion: null,
        lastEditVersion: 8,
        lastEditAt: '2026-12-01T10:08:00.000Z'
      }
    })
    const view4 = render(React.createElement(HistoryCompareBanner))
    expect(view4.getByText('Changed in this range')).toBeTruthy()
    view4.unmount()

    // 5. Holds "Section history" while timelineStatus === 'loading' (no "Viewing <Head>" flash).
    useHistoryStore.setState({
      compare: { ...useHistoryStore.getState().compare, active: false, baseItem: null },
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        headingText: 'Notes',
        sectionStatus: null,
        timelineStatus: 'loading'
      }
    })
    const view5 = render(React.createElement(HistoryCompareBanner))
    expect(view5.getByText('Section history')).toBeTruthy()
    view5.unmount()
  })

  it('toggles includeSubheadings and records includeSubheadingsUserChoice through historySession', () => {
    useHistoryStore.setState({
      sectionScope: {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: 'doc-1',
        tocId: 'h-1',
        hasSubheadings: true,
        includeSubheadings: false,
        includeSubheadingsUserChoice: false
      }
    })

    historySession.toggleSectionSubheadings()
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      includeSubheadings: true,
      includeSubheadingsUserChoice: true
    })

    historySession.toggleSectionSubheadings()
    expect(useHistoryStore.getState().sectionScope).toMatchObject({
      includeSubheadings: false,
      includeSubheadingsUserChoice: true
    })
  })
})
