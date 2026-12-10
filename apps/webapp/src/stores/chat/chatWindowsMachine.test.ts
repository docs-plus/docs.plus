import {
  clampFloatingOpenToViewport,
  clearParkedTray,
  clearWindowJumpRequest,
  closeAllFloatingWindows,
  closeDockedWindow,
  closeFloatingWindow,
  collapseAllFloatingWindows,
  consumeWindowFocusRequest,
  createEmptyChatWindowsState,
  DOCKED_WINDOW_ID,
  expandFloatToFullChat,
  focusFloatingWindow,
  HARD_MAX_SHADED,
  makeWindowId,
  maxOpenFloatsForViewport,
  openDockedWindow,
  openFloatingWindow,
  popOutToFloating,
  restoreFloatingSnapshot,
  restoreParkedTray,
  restoreWindowsFromHistory,
  selectActiveHeadingId,
  selectActiveWindow,
  selectDockedHeadingId,
  selectDockedWindow,
  selectMobilePaneMode,
  selectPadOwnsKeyboard,
  selectWindowById,
  setActiveVoiceWindow,
  setMobilePaneMode,
  shadeFloatingWindow,
  stashWindowsForHistory,
  updateWindowChannelId,
  updateWindowHeadingPath
} from './chatWindowsMachine'
import { useChatWindowsStore } from './chatWindowsStore'

describe('chatWindowsMachine', () => {
  it('enforces exclusive Dock vs Floating mode and deduplicates headingId (I-1)', () => {
    let state = createEmptyChatWindowsState('doc-1')
    expect(selectDockedWindow(state)).toBeNull()
    expect(selectActiveWindow(state)).toBeNull()
    expect(selectActiveHeadingId(state)).toBeNull()

    state = openDockedWindow(state, { headingId: 'h1', documentId: 'doc-1' })
    expect(state.docked?.id).toBe(DOCKED_WINDOW_ID)
    expect(selectDockedHeadingId(state)).toBe('h1')
    expect(selectWindowById(state, DOCKED_WINDOW_ID)?.headingId).toBe('h1')
    expect(selectActiveWindow(state)?.id).toBe(DOCKED_WINDOW_ID)
    expect(selectActiveHeadingId(state)).toBe('h1')
    expect(state.floating).toHaveLength(0)

    // Opening a floating card closes any active Dock.
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    expect(state.docked).toBeNull()
    expect(state.floating.map((w) => w.headingId)).toEqual(['h2'])
    expect(selectActiveWindow(state)?.id).toBe(makeWindowId('h2'))
    expect(selectActiveHeadingId(state)).toBe('h2')

    // Re-opening the same headingId never duplicates it.
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    expect(state.floating).toHaveLength(1)

    // Opening Right/Bottom Dock clears floating tray cleanly.
    state = openDockedWindow(state, { headingId: 'h3', documentId: 'doc-1' })
    expect(state.docked?.headingId).toBe('h3')
    expect(state.floating).toHaveLength(0)
    expect(state.parkedTray).toBeNull()
  })

  it('preserves ADR-0002 mobile paneMode invariants and selectPadOwnsKeyboard', () => {
    let state = createEmptyChatWindowsState('doc-1')
    expect(selectMobilePaneMode(state)).toBe('closed')
    expect(selectPadOwnsKeyboard(state)).toBe(true)

    // Fresh open from closed seeds expanded.
    state = openDockedWindow(state, { headingId: 'h1', documentId: 'doc-1' })
    expect(selectMobilePaneMode(state)).toBe('expanded')
    expect(selectPadOwnsKeyboard(state)).toBe(false)

    // Switching headings while held in half keeps half.
    state = setMobilePaneMode(state, 'half')
    expect(selectMobilePaneMode(state)).toBe('half')
    expect(selectPadOwnsKeyboard(state)).toBe(false)

    state = openDockedWindow(state, { headingId: 'h2', documentId: 'doc-1' })
    expect(selectDockedHeadingId(state)).toBe('h2')
    expect(selectMobilePaneMode(state)).toBe('half')

    // Closing docked resets mobilePaneMode back to closed.
    state = closeDockedWindow(state)
    expect(selectDockedWindow(state)).toBeNull()
    expect(selectMobilePaneMode(state)).toBe('closed')
    expect(selectPadOwnsKeyboard(state)).toBe(true)
  })

  it('enforces hard cap 2 (>= 1280px) / 1 (< 1280px) and LRU protecting voice and focus', () => {
    expect(maxOpenFloatsForViewport(1280)).toBe(2)
    expect(maxOpenFloatsForViewport(1279)).toBe(1)

    let state = createEmptyChatWindowsState('doc-1')
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    expect(state.floating.filter((w) => !w.shaded).map((w) => w.headingId)).toEqual(['h1', 'h2'])

    // Protect h1 with active voice recording -> opening h3 must shade h2 instead of h1.
    state = setActiveVoiceWindow(state, makeWindowId('h1'))
    state = openFloatingWindow(state, { headingId: 'h3', documentId: 'doc-1', maxOpen: 2 })
    expect(state.floating.filter((w) => !w.shaded).map((w) => w.headingId)).toEqual(['h1', 'h3'])
    expect(state.floating.find((w) => w.headingId === 'h2')?.shaded).toBe(true)

    // Narrowing viewport to < 1280px clamps to 1 open card while keeping active window open.
    state = setActiveVoiceWindow(state, null)
    state = clampFloatingOpenToViewport(state, 1)
    expect(state.floating.filter((w) => !w.shaded).map((w) => w.headingId)).toEqual(['h3'])
  })

  it('evicts oldest shaded room beyond HARD_MAX_SHADED = 5', () => {
    let state = createEmptyChatWindowsState('doc-1')
    for (let i = 1; i <= HARD_MAX_SHADED + 3; i += 1) {
      state = openFloatingWindow(state, { headingId: `h${i}`, documentId: 'doc-1', maxOpen: 1 })
    }
    expect(state.floating.filter((w) => !w.shaded)).toHaveLength(1)
    expect(state.floating.filter((w) => w.shaded)).toHaveLength(HARD_MAX_SHADED)
    expect(state.floating.some((w) => w.headingId === 'h1')).toBe(false)
    expect(state.floating.some((w) => w.headingId === 'h8')).toBe(true)
  })

  it('round-trips Floating -> Full Chat parkedTray -> <- Doc and lossless DOCK/UNDOCK cleanly', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    state = updateWindowChannelId(state, makeWindowId('h2'), 'h2', 'ch-2')
    state = updateWindowHeadingPath(state, makeWindowId('h2'), 'h2', [{ id: 'h2', text: 'Sec 2' }])
    state = openFloatingWindow(state, { headingId: 'h3', documentId: 'doc-1', maxOpen: 2 })
    // h1 shaded, h2 & h3 open

    // Expand h2 to Full Chat: lossless channelId + headingPath transfer, parkedTray preserved.
    state = expandFloatToFullChat(state, 'h2')
    expect(state.docked?.id).toBe(DOCKED_WINDOW_ID)
    expect(state.docked?.headingId).toBe('h2')
    expect(state.docked?.channelId).toBe('ch-2')
    expect(state.docked?.headingPath).toEqual([{ id: 'h2', text: 'Sec 2' }])
    expect(state.floating).toHaveLength(0)
    expect(state.parkedTray?.map((w) => w.headingId)).toEqual(['h1', 'h2', 'h3'])

    // User switches rooms in Full Chat to h4, then exits via <- Doc.
    state = openDockedWindow(state, {
      headingId: 'h4',
      documentId: 'doc-1',
      parkExistingFloats: true
    })
    state = updateWindowChannelId(state, DOCKED_WINDOW_ID, 'h4', 'ch-4')
    expect(state.parkedTray?.map((w) => w.headingId)).toEqual(['h1', 'h2', 'h3'])

    state = restoreParkedTray(state, 'h4', 2)
    expect(state.docked).toBeNull()
    expect(state.parkedTray).toBeNull()
    expect(state.activeWindowId).toBe(makeWindowId('h4'))
    expect(selectWindowById(state, makeWindowId('h4'))?.channelId).toBe('ch-4')
    expect(state.floating.filter((w) => !w.shaded).map((w) => w.headingId)).toContain('h4')
    expect(state.floating.filter((w) => !w.shaded)).toHaveLength(2)

    // Docking an open float preserves its resolved channelId & headingPath.
    state = openDockedWindow(state, { headingId: 'h4', documentId: 'doc-1' })
    expect(state.docked?.channelId).toBe('ch-4')
    expect(state.floating).toHaveLength(0)

    // Popping out a docked window preserves its resolved channelId.
    state = popOutToFloating(state, { headingId: 'h4', documentId: 'doc-1', maxOpen: 2 })
    expect(state.docked).toBeNull()
    expect(selectWindowById(state, makeWindowId('h4'))?.channelId).toBe('ch-4')

    // Pop out from Full Chat restores parkedTray with popped channel open & focused.
    state = expandFloatToFullChat(state, 'h4')
    expect(clearParkedTray(state).parkedTray).toBeNull()
    state = popOutToFloating(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    expect(state.docked).toBeNull()
    expect(state.activeWindowId).toBe(makeWindowId('h1'))
    expect(state.floating.find((w) => w.headingId === 'h1')?.shaded).toBe(false)
  })

  it('handles per-window channelId 3-state updates, in-place jumps, focus requests, and history stash/restore', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openDockedWindow(state, {
      headingId: 'h1',
      documentId: 'doc-1',
      composerFocusRequest: { headingId: 'h1', focusOrigin: null }
    })
    expect(state.docked?.channelId).toBeUndefined()

    // Confirm missing (null), then retry reset (undefined), then resolve ('ch-1').
    state = updateWindowChannelId(state, DOCKED_WINDOW_ID, 'h1', null)
    expect(state.docked?.channelId).toBeNull()
    state = updateWindowChannelId(state, DOCKED_WINDOW_ID, 'h1', undefined)
    expect(state.docked?.channelId).toBeUndefined()
    // Stale headingId update is ignored.
    expect(updateWindowChannelId(state, DOCKED_WINDOW_ID, 'h-other', 'ch-stale')).toBe(state)
    state = updateWindowChannelId(state, DOCKED_WINDOW_ID, 'h1', 'ch-1')
    expect(state.docked?.channelId).toBe('ch-1')

    // Same-heading message link produces monotonic in-place jumpRequest without wiping channelId.
    state = openDockedWindow(state, {
      headingId: 'h1',
      documentId: 'doc-1',
      fetchMsgsFromId: 'msg-42'
    })
    expect(state.docked?.channelId).toBe('ch-1')
    expect(state.docked?.jumpRequest).toEqual({ messageId: 'msg-42', nonce: 1 })
    state = clearWindowJumpRequest(state, DOCKED_WINDOW_ID, 999)
    expect(state.docked?.jumpRequest?.nonce).toBe(1)
    state = clearWindowJumpRequest(state, DOCKED_WINDOW_ID, 1)
    expect(state.docked?.jumpRequest).toBeUndefined()

    // Consume composerFocusRequest safely.
    state = openDockedWindow(state, {
      headingId: 'h1',
      documentId: 'doc-1',
      composerFocusRequest: { headingId: 'h1', focusOrigin: null }
    })
    state = consumeWindowFocusRequest(state, DOCKED_WINDOW_ID, 'h-wrong')
    expect(state.docked?.composerFocusRequest?.headingId).toBe('h1')
    state = consumeWindowFocusRequest(state, DOCKED_WINDOW_ID, 'h1')
    expect(state.docked?.composerFocusRequest).toBeUndefined()

    // History stash/restore per documentId with viewport clamp.
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    state = stashWindowsForHistory(state, 'doc-1')
    expect(state.floating).toHaveLength(0)
    expect(state.sessionsByDocumentId.has('doc-1')).toBe(true)

    state = restoreWindowsFromHistory(state, 'doc-1', 1)
    expect(state.sessionsByDocumentId.has('doc-1')).toBe(false)
    expect(state.floating).toHaveLength(2)
    expect(state.floating.filter((w) => !w.shaded)).toHaveLength(1)
  })

  it('supports shade, focus, close, collapseAll, and closeAll + undo restore', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    state = focusFloatingWindow(state, makeWindowId('h1'))
    expect(state.activeWindowId).toBe(makeWindowId('h1'))

    state = shadeFloatingWindow(state, makeWindowId('h1'), true, 2)
    expect(state.activeWindowId).toBe(makeWindowId('h2'))

    state = collapseAllFloatingWindows(state)
    expect(state.floating.every((w) => w.shaded)).toBe(true)
    expect(state.activeWindowId).toBeNull()

    const { next: cleared, snapshot } = closeAllFloatingWindows(state)
    expect(cleared.floating).toHaveLength(0)

    const restored = restoreFloatingSnapshot(cleared, snapshot, 2)
    expect(restored.floating).toHaveLength(2)

    const afterOneClose = closeFloatingWindow(restored, makeWindowId('h1'))
    expect(afterOneClose.floating).toHaveLength(1)

    expect(closeDockedWindow(afterOneClose).floating).toHaveLength(1)
  })

  it('never points activeWindowId at a window immediately re-shaded by voice protection and never leaks fetchMsgsFromId across headings', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 1 })
    state = setActiveVoiceWindow(state, makeWindowId('h1'))

    // maxOpen === 1 with h1 holding active voice: opening h2 immediately re-shades h2,
    // so activeWindowId must stay on open h1 rather than pointing at shaded h2.
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 1 })
    expect(selectWindowById(state, makeWindowId('h2'))?.shaded).toBe(true)
    expect(state.activeWindowId).toBe(makeWindowId('h1'))
    expect(selectActiveWindow(state)?.id).toBe(makeWindowId('h1'))

    // Unshading h2 under the same cap also re-shades h2 and preserves activeWindowId on h1.
    state = shadeFloatingWindow(state, makeWindowId('h2'), false, 1)
    expect(selectWindowById(state, makeWindowId('h2'))?.shaded).toBe(true)
    expect(state.activeWindowId).toBe(makeWindowId('h1'))

    // Different heading with explicit jumpRequest must not inherit previous room's fetchMsgsFromId.
    state = openDockedWindow(state, {
      headingId: 'h1',
      documentId: 'doc-1',
      fetchMsgsFromId: 'msg-from-h1'
    })
    state = openDockedWindow(state, {
      headingId: 'h2',
      documentId: 'doc-1',
      jumpRequest: { messageId: 'msg-in-h2', nonce: 7 }
    })
    expect(state.docked?.fetchMsgsFromId).toBeUndefined()
    expect(state.docked?.jumpRequest).toEqual({ messageId: 'msg-in-h2', nonce: 7 })
  })

  it('preserves Zustand store snapshot identity (prev === next) on no-op transitions', () => {
    useChatWindowsStore.getState().resetAll('doc-1')
    const listener = jest.fn()
    const unsub = useChatWindowsStore.subscribe(listener)

    try {
      const s0 = useChatWindowsStore.getState()
      s0.closeDocked()
      s0.clearParkedTray()
      s0.collapseAllFloating()
      expect(s0.closeAllFloating()).toEqual([])
      s0.clampOpenToViewport(1440)
      expect(useChatWindowsStore.getState()).toBe(s0)
      expect(listener).not.toHaveBeenCalled()

      s0.openFloating({ headingId: 'h1', documentId: 'doc-1', editorWidth: 1440 })
      const s1 = useChatWindowsStore.getState()
      listener.mockClear()

      s1.focusFloating(makeWindowId('h1'))
      s1.clampOpenToViewport(1440)
      expect(useChatWindowsStore.getState()).toBe(s1)
      expect(listener).not.toHaveBeenCalled()

      s1.collapseAllFloating()
      const s2 = useChatWindowsStore.getState()
      listener.mockClear()
      // Already all shaded -> strict no-op.
      s2.collapseAllFloating()
      expect(useChatWindowsStore.getState()).toBe(s2)
      expect(listener).not.toHaveBeenCalled()
    } finally {
      unsub()
      useChatWindowsStore.getState().resetAll()
    }
  })
})
