import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'

import {
  CHAT_DEFAULT_WIDTH,
  CHAT_HEIGHT_STORAGE_KEY,
  CHAT_MIN_HEIGHT,
  CHAT_MIN_WIDTH,
  CHAT_SNAP_HEIGHT,
  createTransitionGate,
  type DesktopPadGeometryInput,
  MIN_DOC_WIDTH,
  persistDesktopChatHeight,
  persistTocWidth,
  readPersistedDesktopChatHeight,
  readPersistedTocWidth,
  resolveDesktopPadGeometry,
  stepSashRelease,
  TOC_DEFAULT_WIDTH,
  TOC_MIN_WIDTH,
  TOC_RAIL_WIDTH,
  TOC_SNAP_WIDTH,
  TOC_WIDTH_STORAGE_KEY
} from './resolveDesktopPadGeometry'

const baseInput = (overrides: Partial<DesktopPadGeometryInput> = {}): DesktopPadGeometryInput => ({
  editorWidth: 1440,
  tocMode: 'wide',
  tocLastWideWidth: TOC_DEFAULT_WIDTH,
  chatOpen: true,
  desktopLayout: 'right',
  preferredDock: 'right',
  chatStoredWidth: CHAT_DEFAULT_WIDTH,
  tocPinnedWideInTightBand: false,
  ...overrides
})

describe('resolveDesktopPadGeometry', () => {
  it('fits default Wide TOC + Doc + Right Dock cleanly at 1440px', () => {
    const g = resolveDesktopPadGeometry(baseInput({ editorWidth: 1440 }))
    expect(g.effectiveChatLayout).toBe('right')
    expect(g.effectiveTocIsRail).toBe(false)
    expect(g.autoCollapsedTocToRail).toBe(false)
    expect(g.effectiveTocWidth).toBe(320)
    expect(g.effectiveChatWidth).toBe(420)
    expect(g.canDockRight).toBe(true)
    expect(g.isTightBand).toBe(false)
    expect(1440 - g.effectiveTocWidth - g.effectiveChatWidth).toBe(700)
  })

  it('softly trims uncustomized 320px TOC to 260px at 1280px so Doc keeps 600px alongside 420px Right Dock', () => {
    const g = resolveDesktopPadGeometry(baseInput({ editorWidth: 1280 }))
    expect(g.effectiveChatLayout).toBe('right')
    expect(g.effectiveTocWidth).toBe(260)
    expect(g.effectiveChatWidth).toBe(420)
    expect(1280 - g.effectiveTocWidth - g.effectiveChatWidth).toBe(600)
  })

  it('respects a user-customized TOC width at 1280px while preserving the 480px document floor', () => {
    const g = resolveDesktopPadGeometry(
      baseInput({ editorWidth: 1280, tocLastWideWidth: 360, chatStoredWidth: 420 })
    )
    expect(g.effectiveTocWidth).toBe(360)
    expect(g.effectiveChatWidth).toBe(420)
    expect(1280 - g.effectiveTocWidth - g.effectiveChatWidth).toBe(500)
  })

  it('clamps TOC toward 240px first, then Right Dock toward 360px at 1080px boundary', () => {
    const g = resolveDesktopPadGeometry(
      baseInput({ editorWidth: 1080, tocLastWideWidth: 400, chatStoredWidth: 500 })
    )
    expect(g.effectiveChatLayout).toBe('right')
    expect(g.effectiveTocIsRail).toBe(false)
    expect(g.effectiveTocWidth).toBe(TOC_MIN_WIDTH)
    expect(g.effectiveChatWidth).toBe(CHAT_MIN_WIDTH)
    expect(1080 - g.effectiveTocWidth - g.effectiveChatWidth).toBe(MIN_DOC_WIDTH)
  })

  it('auto-derives 32px Tick rail at 1024px and subtracts TOC_RAIL_WIDTH from chatMaxWidth', () => {
    const g = resolveDesktopPadGeometry(baseInput({ editorWidth: 1024, chatStoredWidth: 600 }))
    expect(g.effectiveChatLayout).toBe('right')
    expect(g.effectiveTocIsRail).toBe(true)
    expect(g.autoCollapsedTocToRail).toBe(true)
    expect(g.isTightBand).toBe(true)
    expect(g.effectiveTocWidth).toBe(TOC_RAIL_WIDTH)
    // stageWidth (1024) - railInset (32) - MIN_DOC_WIDTH (480) = 512
    expect(g.chatMaxWidth).toBe(512)
    expect(g.effectiveChatWidth).toBe(512)
    expect(1024 - TOC_RAIL_WIDTH - g.effectiveChatWidth).toBe(MIN_DOC_WIDTH)
  })

  it('overrides to Wide TOC + Bottom Dock in the 872–1079px tight band when tocPinnedWideInTightBand is set', () => {
    const g = resolveDesktopPadGeometry(
      baseInput({ editorWidth: 1024, tocPinnedWideInTightBand: true })
    )
    expect(g.effectiveChatLayout).toBe('bottom')
    expect(g.effectiveTocIsRail).toBe(false)
    expect(g.autoCollapsedTocToRail).toBe(false)
    expect(g.effectiveTocWidth).toBe(320)
  })

  it('preserves Right Dock at the exact 872px rail floor and falls back to Bottom at 871px', () => {
    const at872 = resolveDesktopPadGeometry(baseInput({ editorWidth: 872 }))
    expect(at872.canDockRight).toBe(true)
    expect(at872.effectiveChatLayout).toBe('right')
    expect(at872.effectiveTocIsRail).toBe(true)
    expect(at872.chatMaxWidth).toBe(CHAT_MIN_WIDTH)
    expect(at872.effectiveChatWidth).toBe(CHAT_MIN_WIDTH)

    const at871 = resolveDesktopPadGeometry(baseInput({ editorWidth: 871 }))
    expect(at871.canDockRight).toBe(false)
    expect(at871.effectiveChatLayout).toBe('bottom')
    expect(at871.effectiveTocIsRail).toBe(false)
  })

  it('falls back to Bottom Dock at 820px without altering Wide TOC', () => {
    const g = resolveDesktopPadGeometry(baseInput({ editorWidth: 820 }))
    expect(g.canDockRight).toBe(false)
    expect(g.effectiveChatLayout).toBe('bottom')
    expect(g.effectiveTocIsRail).toBe(false)
    expect(g.effectiveTocWidth).toBe(320)
  })

  it('auto-promotes Tick rail to Wide TOC in Full Chat Mode and caps TOC at 40%', () => {
    const g = resolveDesktopPadGeometry(
      baseInput({
        editorWidth: 768,
        tocMode: 'rail',
        tocLastWideWidth: 380,
        desktopLayout: 'full'
      })
    )
    expect(g.effectiveChatLayout).toBe('full')
    expect(g.effectiveTocIsRail).toBe(false)
    expect(g.autoCollapsedTocToRail).toBe(false)
    expect(g.tocMaxWidth).toBe(Math.floor(768 * 0.4))
    expect(g.effectiveTocWidth).toBe(Math.floor(768 * 0.4))
    expect(g.effectiveChatWidth).toBe(768 - Math.floor(768 * 0.4))
  })

  it('solves all 6 Full Chat Channel details breakpoints with 0px TOC shift across 1180–1600px and >= 520px feed floor', () => {
    const matrix: Array<{
      editorWidth: number
      closed: { toc: number; feed: number }
      open: { mode: 'docked' | 'overlay'; toc: number; feed: number; inspector: number }
    }> = [
      {
        editorWidth: 1600,
        closed: { toc: 320, feed: 1280 },
        open: { mode: 'docked', toc: 320, feed: 960, inspector: 320 }
      },
      {
        editorWidth: 1440,
        closed: { toc: 320, feed: 1120 },
        open: { mode: 'docked', toc: 320, feed: 800, inspector: 320 }
      },
      {
        editorWidth: 1280,
        closed: { toc: 320, feed: 960 },
        open: { mode: 'docked', toc: 320, feed: 640, inspector: 320 }
      },
      {
        editorWidth: 1180,
        closed: { toc: 320, feed: 860 },
        open: { mode: 'docked', toc: 320, feed: 560, inspector: 300 }
      },
      {
        editorWidth: 1024,
        closed: { toc: 320, feed: 704 },
        open: { mode: 'overlay', toc: 320, feed: 704, inspector: 320 }
      },
      {
        editorWidth: 872,
        closed: { toc: 260, feed: 612 },
        open: { mode: 'overlay', toc: 260, feed: 612, inspector: 300 }
      }
    ]

    for (const row of matrix) {
      const closed = resolveDesktopPadGeometry(
        baseInput({
          editorWidth: row.editorWidth,
          desktopLayout: 'full',
          inspectorOpen: false
        })
      )
      expect(closed.inspectorMode).toBe('closed')
      expect(closed.effectiveInspectorWidth).toBe(0)
      expect(closed.effectiveTocWidth).toBe(row.closed.toc)
      expect(closed.effectiveFeedWidth).toBe(row.closed.feed)

      const open = resolveDesktopPadGeometry(
        baseInput({
          editorWidth: row.editorWidth,
          desktopLayout: 'full',
          inspectorOpen: true
        })
      )
      expect(open.inspectorMode).toBe(row.open.mode)
      expect(open.effectiveTocWidth).toBe(row.open.toc)
      expect(open.effectiveFeedWidth).toBe(row.open.feed)
      expect(open.effectiveInspectorWidth).toBe(row.open.inspector)
      expect(open.effectiveFeedWidth).toBeGreaterThanOrEqual(520)
      expect(open.effectiveTocWidth).toBe(closed.effectiveTocWidth)
    }
  })

  it('trims inspector toward 300px then clamps custom wide TOC toward 240px to hold the 520px Full Chat feed floor', () => {
    const g = resolveDesktopPadGeometry(
      baseInput({
        editorWidth: 1200,
        desktopLayout: 'full',
        tocLastWideWidth: 420,
        inspectorOpen: true
      })
    )
    expect(g.inspectorMode).toBe('docked')
    expect(g.effectiveInspectorWidth).toBe(300)
    expect(g.effectiveTocWidth).toBe(380)
    expect(g.effectiveFeedWidth).toBe(520)
  })

  it('auto-opens Channel details on >= 1280px, remembers session dismiss, and pulses transitionGate synchronously', () => {
    desktopPadGeometryActions.resetInspectorForTests()
    desktopPadGeometryActions.syncViewportMetrics(1440, 900)
    desktopPadGeometryActions.syncChatOpen(true, 'full')

    expect(useDesktopPadGeometry.getState().inspectorMode).toBe('docked')
    expect(useDesktopPadGeometry.getState().effectiveInspectorWidth).toBe(320)

    desktopPadGeometryActions.toggleInspector()
    expect(useDesktopPadGeometry.getState().inspectorMode).toBe('closed')
    expect(useDesktopPadGeometry.getState().isTransitioning()).toBe(true)

    // Re-entering Full Chat remembers manual dismiss for the session.
    desktopPadGeometryActions.syncChatOpen(false)
    desktopPadGeometryActions.syncChatOpen(true, 'full')
    expect(useDesktopPadGeometry.getState().inspectorMode).toBe('closed')
    desktopPadGeometryActions.resetInspectorForTests()
  })

  it('keeps standard 46% Wide TOC cap when chat is closed or Bottom Dock', () => {
    const closed = resolveDesktopPadGeometry(
      baseInput({ editorWidth: 1000, chatOpen: false, tocLastWideWidth: 500 })
    )
    expect(closed.tocMaxWidth).toBe(460)
    expect(closed.effectiveTocWidth).toBe(460)

    const bottom = resolveDesktopPadGeometry(
      baseInput({
        editorWidth: 1000,
        desktopLayout: 'bottom',
        preferredDock: 'bottom',
        tocLastWideWidth: 500
      })
    )
    expect(bottom.effectiveChatLayout).toBe('bottom')
    expect(bottom.tocMaxWidth).toBe(460)
    expect(bottom.effectiveTocWidth).toBe(460)
  })

  it('clamps derived effectiveTocWidth and effectiveChatHeight on viewport narrowing without mutating stored dimensions or localStorage', () => {
    localStorage.clear()
    persistTocWidth(420)
    persistDesktopChatHeight(600)

    const input: DesktopPadGeometryInput = baseInput({
      editorWidth: 700,
      viewportHeight: 500,
      desktopLayout: 'bottom',
      preferredDock: 'bottom',
      tocLastWideWidth: 420,
      chatStoredHeight: 600
    })
    const narrowed = resolveDesktopPadGeometry(input)

    // Derived dimensions clamp to the narrow viewport (46% of 700 = 322; 85% of 500 = 425).
    expect(narrowed.effectiveTocWidth).toBe(322)
    expect(narrowed.chatMaxHeight).toBe(425)
    expect(narrowed.effectiveChatHeight).toBe(425)

    // Stored input & persisted storage stay untouched so widening restores user sizes.
    expect(input.tocLastWideWidth).toBe(420)
    expect(input.chatStoredHeight).toBe(600)
    expect(localStorage.getItem(TOC_WIDTH_STORAGE_KEY)).toBe('420')
    expect(localStorage.getItem(CHAT_HEIGHT_STORAGE_KEY)).toBe('600')
    expect(readPersistedTocWidth()).toBe(420)
    expect(readPersistedDesktopChatHeight()).toBe(600)

    const widened = resolveDesktopPadGeometry({
      ...input,
      editorWidth: 1440,
      viewportHeight: 1000
    })
    expect(widened.effectiveTocWidth).toBe(420)
    expect(widened.effectiveChatHeight).toBe(600)
  })

  it('resolves unified stepSashRelease across snap-to-hide, abort-to-min, reduced motion, and Full Chat TOC floor', () => {
    // Bottom Dock chat: < min/2 snaps to close (tweened normally, immediate on reduced motion).
    expect(
      stepSashRelease({
        intended: CHAT_SNAP_HEIGHT - 10,
        painted: CHAT_SNAP_HEIGHT - 10,
        minSize: CHAT_MIN_HEIGHT,
        snapSize: CHAT_SNAP_HEIGHT,
        maxSize: 700,
        collapsedSize: 0,
        reducedMotion: false
      })
    ).toEqual({ action: 'settle-hide', targetSize: 0 })

    expect(
      stepSashRelease({
        intended: CHAT_SNAP_HEIGHT - 10,
        painted: CHAT_SNAP_HEIGHT - 10,
        minSize: CHAT_MIN_HEIGHT,
        snapSize: CHAT_SNAP_HEIGHT,
        maxSize: 700,
        collapsedSize: 0,
        reducedMotion: true
      })
    ).toEqual({ action: 'hide-now', size: 0 })

    // Between snapSize and minSize: bounces back to minSize (or snaps immediately on reduced motion).
    expect(
      stepSashRelease({
        intended: 240,
        painted: 240,
        minSize: CHAT_MIN_HEIGHT,
        snapSize: CHAT_SNAP_HEIGHT,
        maxSize: 700,
        collapsedSize: 0,
        reducedMotion: false
      })
    ).toEqual({ action: 'settle-min', targetSize: CHAT_MIN_HEIGHT })

    expect(
      stepSashRelease({
        intended: 240,
        painted: 240,
        minSize: CHAT_MIN_HEIGHT,
        snapSize: CHAT_SNAP_HEIGHT,
        maxSize: 700,
        collapsedSize: 0,
        reducedMotion: true
      })
    ).toEqual({ action: 'abort-now', size: CHAT_MIN_HEIGHT })

    // Full Chat TOC (`disableSnapToHide: true`): never snaps to rail; floors at 240px.
    expect(
      stepSashRelease({
        intended: TOC_SNAP_WIDTH - 40,
        painted: TOC_MIN_WIDTH,
        minSize: TOC_MIN_WIDTH,
        snapSize: TOC_SNAP_WIDTH,
        maxSize: 500,
        collapsedSize: TOC_RAIL_WIDTH,
        reducedMotion: false,
        disableSnapToHide: true
      })
    ).toEqual({ action: 'abort-now', size: TOC_MIN_WIDTH })
  })

  it('keeps transition gate token-balanced on duplicate release and pulses synchronously before layout flip notifies subscribers', () => {
    let clock = 1000
    const gate = createTransitionGate(150, () => clock)
    expect(gate.isTransitioning()).toBe(false)

    const releaseFirst = gate.beginDrag()
    const releaseSecond = gate.beginDrag()
    expect(gate.isTransitioning()).toBe(true)

    // Idempotent duplicate release of the first token must not clear the second active drag.
    releaseFirst()
    releaseFirst()
    clock += 500
    expect(gate.isTransitioning()).toBe(true)

    // Releasing the second token starts the 150ms tail pulse, then clears once elapsed.
    releaseSecond()
    expect(gate.isTransitioning()).toBe(true)
    clock += 149
    expect(gate.isTransitioning()).toBe(true)
    clock += 1
    expect(gate.isTransitioning()).toBe(false)

    // Synchronous pulse ordering: subscribers observing a layout flip must already see isTransitioning() === true.
    desktopPadGeometryActions.syncChatOpen(true, 'bottom')
    const observedInSubscriber: boolean[] = []
    const unsub = useDesktopPadGeometry.subscribe((state) => {
      if (state.effectiveLayout === 'full') {
        observedInSubscriber.push(state.isTransitioning())
      }
    })
    try {
      desktopPadGeometryActions.setDesktopLayout('full')
      expect(observedInSubscriber).toEqual([true])
    } finally {
      unsub()
      desktopPadGeometryActions.syncChatOpen(false)
    }
  })
})
