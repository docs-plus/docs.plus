import {
  clampFloatingOpenToViewport,
  closeAllFloatingWindows,
  closeDockedWindow,
  closeFloatingWindow,
  collapseAllFloatingWindows,
  createEmptyChatWindowsState,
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
  setActiveVoiceWindow,
  shadeFloatingWindow
} from './chatWindowsMachine'

describe('chatWindowsMachine', () => {
  it('enforces exclusive Dock vs Floating mode and deduplicates headingId (I-1)', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openDockedWindow(state, { headingId: 'h1', documentId: 'doc-1' })
    expect(state.docked?.headingId).toBe('h1')
    expect(state.floating).toHaveLength(0)

    // Opening a floating card closes any active Dock.
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    expect(state.docked).toBeNull()
    expect(state.floating.map((w) => w.headingId)).toEqual(['h2'])

    // Re-opening the same headingId never duplicates it.
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    expect(state.floating).toHaveLength(1)

    // Opening Right/Bottom Dock clears floating tray cleanly.
    state = openDockedWindow(state, { headingId: 'h3', documentId: 'doc-1' })
    expect(state.docked?.headingId).toBe('h3')
    expect(state.floating).toHaveLength(0)
    expect(state.parkedTray).toBeNull()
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

  it('round-trips Floating -> Full Chat parkedTray -> <- Doc and Pop out cleanly', () => {
    let state = createEmptyChatWindowsState('doc-1')
    state = openFloatingWindow(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h2', documentId: 'doc-1', maxOpen: 2 })
    state = openFloatingWindow(state, { headingId: 'h3', documentId: 'doc-1', maxOpen: 2 })
    // h1 shaded, h2 & h3 open

    state = expandFloatToFullChat(state, 'h2')
    expect(state.docked?.headingId).toBe('h2')
    expect(state.floating).toHaveLength(0)
    expect(state.parkedTray?.map((w) => w.headingId)).toEqual(['h1', 'h2', 'h3'])

    // User switches rooms in Full Chat to h4, then exits via <- Doc.
    state = openDockedWindow(state, {
      headingId: 'h4',
      documentId: 'doc-1',
      parkExistingFloats: true
    })
    expect(state.parkedTray?.map((w) => w.headingId)).toEqual(['h1', 'h2', 'h3'])

    state = restoreParkedTray(state, 'h4', 2)
    expect(state.docked).toBeNull()
    expect(state.parkedTray).toBeNull()
    expect(state.activeWindowId).toBe(makeWindowId('h4'))
    expect(state.floating.filter((w) => !w.shaded).map((w) => w.headingId)).toContain('h4')
    expect(state.floating.filter((w) => !w.shaded)).toHaveLength(2)

    // Pop out from Full Chat restores parkedTray with popped channel open & focused.
    state = expandFloatToFullChat(state, 'h4')
    state = popOutToFloating(state, { headingId: 'h1', documentId: 'doc-1', maxOpen: 2 })
    expect(state.docked).toBeNull()
    expect(state.activeWindowId).toBe(makeWindowId('h1'))
    expect(state.floating.find((w) => w.headingId === 'h1')?.shaded).toBe(false)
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
})
