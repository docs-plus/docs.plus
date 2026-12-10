jest.mock('@components/chatroom/ChatroomContext', () => ({
  useChatroomContext: jest.fn()
}))

jest.mock('@utils/analytics', () => ({
  trackEvent: jest.fn()
}))

import { headingChat } from '@services/headingChat'
import { sectionChanges, useSectionChanges } from '@services/sectionChanges'
import { armCompareSince, createInitialHistoryState, useHistoryStore } from '@stores'
import { formatRelativeTime } from '@utils/formatTime'

import {
  openSectionHistoryFromHeadingChat,
  passesDuplicateWorkspaceGuard
} from './SectionChangeLine'

describe('SectionChangeLine Duplicate-pad workspace_id guard', () => {
  it('allows display when no channel row exists yet or when workspace_id matches documentId', () => {
    const empty = new Map<string, { workspace_id?: string | null } | null>()
    expect(
      passesDuplicateWorkspaceGuard(empty, {
        channelId: 'ch-1',
        headingId: 'h-1',
        documentId: 'doc-1'
      })
    ).toBe(true)

    const matching = new Map([['ch-1', { workspace_id: 'doc-1' }]])
    expect(
      passesDuplicateWorkspaceGuard(matching, {
        channelId: 'ch-1',
        headingId: 'h-1',
        documentId: 'doc-1'
      })
    ).toBe(true)
  })

  it('hides when the channel row belongs to another document or lacks workspace_id', () => {
    const copiedPad = new Map([['ch-1', { workspace_id: 'source-doc' }]])
    expect(
      passesDuplicateWorkspaceGuard(copiedPad, {
        channelId: 'ch-1',
        headingId: 'h-1',
        documentId: 'copy-doc'
      })
    ).toBe(false)

    const missingWorkspace = new Map([['ch-1', { workspace_id: undefined }]])
    expect(
      passesDuplicateWorkspaceGuard(missingWorkspace, {
        channelId: 'ch-1',
        headingId: 'h-1',
        documentId: 'doc-1'
      })
    ).toBe(false)

    const nullWorkspace = new Map([['h-1', { workspace_id: null }]])
    expect(
      passesDuplicateWorkspaceGuard(nullWorkspace, {
        channelId: '',
        headingId: 'h-1',
        documentId: 'doc-1'
      })
    ).toBe(false)
  })

  it('prefers channelId lookup over headingId fallback', () => {
    const channels = new Map([
      ['ch-1', { workspace_id: 'doc-1' }],
      ['h-1', { workspace_id: 'other-doc' }]
    ])
    expect(
      passesDuplicateWorkspaceGuard(channels, {
        channelId: 'ch-1',
        headingId: 'h-1',
        documentId: 'doc-1'
      })
    ).toBe(true)
  })
})

describe('openSectionHistoryFromHeadingChat', () => {
  let closeSpy: jest.SpyInstance

  beforeEach(() => {
    sectionChanges.reset()
    closeSpy = jest.spyOn(headingChat, 'close')
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-slug')
  })

  afterEach(() => {
    closeSpy.mockRestore()
    sectionChanges.reset()
    useHistoryStore.setState(createInitialHistoryState())
    window.history.replaceState(null, '', '/doc-slug')
  })

  it('desktop eagerly sets sectionScope + pendingCompare + returnToHeadingChat, defers markViewed, and opens #history?section=<tocId>', async () => {
    useSectionChanges.setState({ changedTocIds: new Set(['h-1', 'h-2']) })

    await openSectionHistoryFromHeadingChat({
      documentId: 'doc-1',
      tocId: 'h-1',
      headingText: 'Intro',
      since: '2026-12-01T10:00:00.000Z',
      variant: 'desktop'
    })

    expect(closeSpy).not.toHaveBeenCalled()
    // markViewed is deferred until History actually mounts/loads for (documentId, tocId).
    expect(useSectionChanges.getState().viewedTocIds.has('h-1')).toBe(false)
    expect(useSectionChanges.getState().changedTocIds.has('h-1')).toBe(true)
    const historyState = useHistoryStore.getState()
    expect(historyState.sectionScope.documentId).toBe('doc-1')
    expect(historyState.sectionScope.tocId).toBe('h-1')
    expect(historyState.sectionScope.headingText).toBe('Intro')
    expect(historyState.returnToHeadingChat).toEqual({ documentId: 'doc-1', tocId: 'h-1' })
    expect(historyState.pendingCompare).toEqual({
      kind: 'section',
      documentId: 'doc-1',
      tocId: 'h-1',
      since: '2026-12-01T10:00:00.000Z',
      returnToHeadingChat: true
    })
    expect(window.location.hash).toBe('#history?section=h-1')
  })

  it('mobile closes ChatPane and waits for { chatPane: true } history marker pop before writing #history?section=<tocId>', async () => {
    window.history.replaceState({ chatPane: true }, '', '/doc-slug')

    const promise = openSectionHistoryFromHeadingChat({
      documentId: 'doc-1',
      tocId: 'h-2',
      headingText: 'Details',
      since: '2026-12-01T10:00:00.000Z',
      variant: 'mobile'
    })

    // Allow dynamic import microtask in armCompareSection to resolve before asserting closeSpy.
    await new Promise((r) => setTimeout(r, 0))
    expect(closeSpy).toHaveBeenCalledWith('silent')
    expect(window.location.hash).toBe('')

    window.history.replaceState(null, '', '/doc-slug')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await promise

    expect(window.location.hash).toBe('#history?section=h-2')
    expect(useHistoryStore.getState().sectionScope.tocId).toBe('h-2')
    expect(useHistoryStore.getState().sectionScope.headingText).toBe('Details')
    expect(useSectionChanges.getState().viewedTocIds.has('h-2')).toBe(false)
  })

  it('mobile armCompareSection bails without writing #history if superseded by armCompareSince while awaiting pane settle', async () => {
    window.history.replaceState({ chatPane: true }, '', '/doc-slug')

    const promise = openSectionHistoryFromHeadingChat({
      documentId: 'doc-1',
      tocId: 'h-2',
      since: '2026-12-01T10:00:00.000Z',
      variant: 'mobile'
    })

    await new Promise((r) => setTimeout(r, 0))
    expect(closeSpy).toHaveBeenCalledWith('silent')

    // Another arm wins before popstate settles.
    await armCompareSince({
      documentId: 'doc-1',
      baselineAt: '2026-12-01T09:00:00.000Z'
    })

    window.history.replaceState(null, '', '/doc-slug')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await promise

    expect(window.location.hash).toBe('')
    expect(useHistoryStore.getState().sectionScope.tocId).toBeNull()
  })
})

describe('formatRelativeTime', () => {
  const now = new Date('2026-12-02T12:00:00.000Z')

  it('formats seconds, minutes, hours, yesterday, days, and handles invalid dates', () => {
    expect(formatRelativeTime('2026-12-02T11:59:30.000Z', now)).toBe('Just now')
    expect(formatRelativeTime('2026-12-02T11:45:00.000Z', now)).toBe('15 min ago')
    expect(formatRelativeTime('2026-12-02T11:00:00.000Z', now)).toBe('1 hour ago')
    expect(formatRelativeTime('2026-12-02T07:00:00.000Z', now)).toBe('5 hours ago')
    expect(formatRelativeTime('2026-12-01T10:00:00.000Z', now)).toBe('Yesterday')
    expect(formatRelativeTime('2026-11-28T10:00:00.000Z', now)).toBe('4 days ago')
    expect(formatRelativeTime('2026-11-10T10:00:00.000Z', now)).toMatch(/Nov\s+10|10\s+Nov/)
    expect(formatRelativeTime('invalid-date', now)).toBe('')
  })
})
