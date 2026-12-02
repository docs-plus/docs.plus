jest.mock('@api', () => ({
  getWorkspaceMemberLastLeft: jest.fn()
}))

jest.mock('@utils/analytics', () => ({
  trackEvent: jest.fn()
}))

import { getWorkspaceMemberLastLeft } from '@api'
import { trackEvent } from '@utils/analytics'

import {
  clearOpenHeadingSectionStatus,
  getFrozenVisitLastLeft,
  HISTORY_SECTION_MSG,
  initSectionChangesVisit,
  isValidSectionTocId,
  markSectionChangesViewed,
  parseChangedTocReply,
  parseHeadingStatusReply,
  requestChangedTocForVisit,
  requestHeadingSectionStatus,
  resetSectionChangesVisit,
  type SectionStatelessProvider,
  useSectionChangesStore
} from './useSectionChanges'

const mockedGetLastLeft = getWorkspaceMemberLastLeft as jest.Mock
const mockedTrackEvent = trackEvent as jest.Mock

function createMockProvider() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const sent: string[] = []

  const provider: SectionStatelessProvider = {
    on: jest.fn((event: string, fn: (...args: unknown[]) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(fn)
      listeners.set(event, set)
      return provider as never
    }),
    off: jest.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(fn)
      return provider as never
    }),
    sendStateless: jest.fn((payload: string) => {
      sent.push(payload)
    })
  }

  return {
    provider,
    sent,
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    emitStateless: (payload: unknown) => {
      const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
      for (const fn of [...(listeners.get('stateless') ?? [])]) {
        fn({ payload: raw })
      }
    },
    emitDestroy: () => {
      for (const fn of [...(listeners.get('destroy') ?? [])]) {
        fn()
      }
    }
  }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('useSectionChanges parsers', () => {
  it('validates tocId length bounds and rejects control characters', () => {
    expect(isValidSectionTocId('h1')).toBe(true)
    expect(isValidSectionTocId('12345678-1234-1234-1234-123456789012')).toBe(true)
    expect(isValidSectionTocId('')).toBe(false)
    expect(isValidSectionTocId('a'.repeat(37))).toBe(false)
    expect(isValidSectionTocId('h1\n')).toBe(false)
    expect(isValidSectionTocId('h1\x00')).toBe(false)
    expect(isValidSectionTocId('h1\x7f')).toBe(false)
    expect(isValidSectionTocId(null)).toBe(false)
  })

  it('parses changed-toc replies with deduplication and strips invalid tocIds', () => {
    const raw = JSON.stringify({
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'changed-toc',
      documentId: 'doc-1',
      since: '2026-12-01T10:00:00.000Z',
      changedTocIds: ['h1', 'h2', 'h1', '', 'bad\nid', 'a'.repeat(37)],
      anchorVersion: 3,
      headVersion: 7
    })

    expect(parseChangedTocReply(raw, 'doc-1', '2026-12-01T10:00:00.000Z')).toEqual({
      kind: 'matched',
      reply: { changedTocIds: ['h1', 'h2'] }
    })
  })

  it('forces changedTocIds empty on degraded changed-toc replies and drops mismatched document/since', () => {
    const degraded = parseChangedTocReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'changed-toc',
        documentId: 'doc-1',
        since: '2026-12-01T10:00:00.000Z',
        changedTocIds: ['h1'],
        degraded: true
      }),
      'doc-1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(degraded).toEqual({
      kind: 'matched',
      reply: { changedTocIds: [], degraded: true }
    })

    const wrongDoc = parseChangedTocReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'changed-toc',
        documentId: 'doc-other',
        since: '2026-12-01T10:00:00.000Z',
        changedTocIds: ['h1']
      }),
      'doc-1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(wrongDoc).toBeNull()

    const wrongSince = parseChangedTocReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'changed-toc',
        documentId: 'doc-1',
        since: '2026-12-02T10:00:00.000Z',
        changedTocIds: ['h1']
      }),
      'doc-1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(wrongSince).toBeNull()

    const legacyError = parseChangedTocReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        error: 'history_failed'
      }),
      'doc-1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(legacyError).toEqual({ kind: 'failed' })
  })

  it('parses heading-status replies, validates changedAt, and scopes errors by tocId', () => {
    const valid = parseHeadingStatusReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'heading-status',
        documentId: 'doc-1',
        tocId: 'h1',
        since: '2026-12-01T10:00:00.000Z',
        status: 'changed',
        changedAt: '2026-12-01T12:00:00.000Z'
      }),
      'doc-1',
      'h1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(valid).toEqual({
      kind: 'matched',
      reply: { status: 'changed', changedAt: '2026-12-01T12:00:00.000Z' }
    })

    const badTimestamp = parseHeadingStatusReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'heading-status',
        documentId: 'doc-1',
        tocId: 'h1',
        status: 'changed',
        changedAt: 'not-a-date'
      }),
      'doc-1',
      'h1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(badTimestamp).toEqual({ kind: 'matched', reply: { status: 'changed' } })

    const otherHeadingError = parseHeadingStatusReply(
      JSON.stringify({
        msg: 'history.response',
        type: HISTORY_SECTION_MSG,
        mode: 'heading-status',
        tocId: 'h2',
        error: 'history_failed'
      }),
      'doc-1',
      'h1',
      '2026-12-01T10:00:00.000Z'
    )
    expect(otherHeadingError).toBeNull()
  })
})

describe('useSectionChanges visit lifecycle', () => {
  beforeEach(() => {
    resetSectionChangesVisit()
    mockedGetLastLeft.mockReset()
    mockedTrackEvent.mockReset()
  })

  afterEach(() => {
    resetSectionChangesVisit()
  })

  it('freezes Last left once per (userId, documentId) visit and ignores stale reads after switch', async () => {
    let resolveFirst!: (value: { data: { last_connection_closed_at: string }; error: null }) => void
    mockedGetLastLeft
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({
        data: { last_connection_closed_at: '2026-12-02T08:00:00.000Z' },
        error: null
      })

    initSectionChangesVisit('doc-1', 'user-1')
    initSectionChangesVisit('doc-1', 'user-1')
    expect(mockedGetLastLeft).toHaveBeenCalledTimes(1)

    // Switching documents before doc-1 resolves discards the stale answer.
    initSectionChangesVisit('doc-2', 'user-1')
    resolveFirst({ data: { last_connection_closed_at: '2026-12-01T08:00:00.000Z' }, error: null })
    await flushMicrotasks()

    expect(getFrozenVisitLastLeft('doc-1')).toBeNull()
    expect(getFrozenVisitLastLeft('doc-2')).toBe('2026-12-02T08:00:00.000Z')
  })

  it('sends one changed-toc read per visit, filters already-viewed ids, and cleans up WS listeners', async () => {
    mockedGetLastLeft.mockResolvedValueOnce({
      data: { last_connection_closed_at: '2026-12-01T10:00:00.000Z' },
      error: null
    })

    initSectionChangesVisit('doc-1', 'user-1')
    await flushMicrotasks()

    const mock = createMockProvider()
    markSectionChangesViewed('h1')
    requestChangedTocForVisit(mock.provider, 'doc-1', 'user-1')
    requestChangedTocForVisit(mock.provider, 'doc-1', 'user-1')

    expect(mock.sent).toHaveLength(1)
    expect(JSON.parse(mock.sent[0])).toEqual({
      msg: HISTORY_SECTION_MSG,
      mode: 'changed-toc',
      documentId: 'doc-1',
      since: '2026-12-01T10:00:00.000Z'
    })
    expect(mock.listenerCount('stateless')).toBe(1)

    mock.emitStateless({
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'changed-toc',
      documentId: 'doc-1',
      since: '2026-12-01T10:00:00.000Z',
      changedTocIds: ['h1', 'h2'],
      anchorVersion: 2,
      headVersion: 5
    })

    expect(mock.listenerCount('stateless')).toBe(0)
    expect([...useSectionChangesStore.getState().changedTocIds]).toEqual(['h2'])
  })

  it('clears tocFetchKey when provider destroys before changed-toc replies so a replacement provider retries', async () => {
    mockedGetLastLeft.mockResolvedValueOnce({
      data: { last_connection_closed_at: '2026-12-01T10:00:00.000Z' },
      error: null
    })

    initSectionChangesVisit('doc-1', 'user-1')
    await flushMicrotasks()

    const first = createMockProvider()
    requestChangedTocForVisit(first.provider, 'doc-1', 'user-1')
    expect(first.sent).toHaveLength(1)

    first.emitDestroy()
    expect(first.listenerCount('stateless')).toBe(0)
    expect(useSectionChangesStore.getState().tocFetchKey).toBeNull()

    const second = createMockProvider()
    requestChangedTocForVisit(second.provider, 'doc-1', 'user-1')
    expect(second.sent).toHaveLength(1)
  })

  it('dedupes heading-status across #402 remount, reconciles unchanged against TOC, and clears on view/close', async () => {
    const since = '2026-12-01T10:00:00.000Z'
    mockedGetLastLeft.mockResolvedValueOnce({
      data: { last_connection_closed_at: since },
      error: null
    })

    initSectionChangesVisit('doc-1', 'user-1')
    await flushMicrotasks()
    useSectionChangesStore.setState({ changedTocIds: new Set(['h1', 'h2']) })

    const mock = createMockProvider()
    requestHeadingSectionStatus({
      provider: mock.provider,
      documentId: 'doc-1',
      userId: 'user-1',
      tocId: 'h1',
      since
    })
    requestHeadingSectionStatus({
      provider: mock.provider,
      documentId: 'doc-1',
      userId: 'user-1',
      tocId: 'h1',
      since
    })
    expect(mock.sent).toHaveLength(1)

    mock.emitStateless({
      msg: 'history.response',
      type: HISTORY_SECTION_MSG,
      mode: 'heading-status',
      documentId: 'doc-1',
      tocId: 'h1',
      since,
      status: 'unchanged'
    })

    expect(useSectionChangesStore.getState().headingStatusByTocId.get('h1')?.status).toBe(
      'unchanged'
    )
    expect(useSectionChangesStore.getState().changedTocIds.has('h1')).toBe(false)
    expect(useSectionChangesStore.getState().changedTocIds.has('h2')).toBe(true)
    expect(mockedTrackEvent).toHaveBeenCalledWith('section_change_line_read', {
      outcome: 'unchanged'
    })

    clearOpenHeadingSectionStatus('h1')
    expect(useSectionChangesStore.getState().headingStatusByTocId.has('h1')).toBe(false)

    markSectionChangesViewed('h2')
    expect(useSectionChangesStore.getState().changedTocIds.has('h2')).toBe(false)
    requestHeadingSectionStatus({
      provider: mock.provider,
      documentId: 'doc-1',
      userId: 'user-1',
      tocId: 'h2',
      since
    })
    expect(mock.sent).toHaveLength(1)
  })

  it('transitions pending heading-status to unknown when provider destroys before reply', async () => {
    const since = '2026-12-01T10:00:00.000Z'
    mockedGetLastLeft.mockResolvedValueOnce({
      data: { last_connection_closed_at: since },
      error: null
    })

    initSectionChangesVisit('doc-1', 'user-1')
    await flushMicrotasks()

    const mock = createMockProvider()
    requestHeadingSectionStatus({
      provider: mock.provider,
      documentId: 'doc-1',
      userId: 'user-1',
      tocId: 'h1',
      since
    })

    mock.emitDestroy()
    expect(mock.listenerCount('stateless')).toBe(0)
    expect(useSectionChangesStore.getState().headingStatusByTocId.get('h1')?.status).toBe('unknown')
  })
})
