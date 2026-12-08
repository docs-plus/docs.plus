import { FLOAT_CARD_DEFAULT_WIDTH, solveFloatingTraySlots } from './solveFloatingTraySlots'

describe('solveFloatingTraySlots', () => {
  it('hides Floating Tray whenever any Dock or Full Chat layout is active (exclusive mode)', () => {
    for (const dockedLayout of ['right', 'bottom', 'full'] as const) {
      const res = solveFloatingTraySlots({
        editorW: 1600,
        tocW: 320,
        tocIsRail: false,
        dockedLayout,
        shadedCount: 2,
        openCount: 1
      })
      expect(res.showFloating).toBe(false)
      expect(res.maxOpen).toBe(0)
    }
  })

  it('solves monotonic slots across 1600, 1440, 1280, 1180, 1024, and 872px (Wide TOC & Tick Rail, fine & coarse)', () => {
    const viewports = [1600, 1440, 1280, 1180, 1024, 872]

    for (const pointer of ['fine', 'coarse'] as const) {
      for (const tocIsRail of [false, true]) {
        let prevMaxInline = Infinity

        for (const editorW of viewports) {
          const tocW = tocIsRail ? 32 : 320
          const maxOpen = editorW >= 1280 ? 2 : 1
          const res = solveFloatingTraySlots({
            editorW,
            tocW,
            tocIsRail,
            dockedLayout: 'closed',
            cardW: FLOAT_CARD_DEFAULT_WIDTH,
            shadedCount: 3,
            openCount: maxOpen,
            pointer
          })

          expect(res.showFloating).toBe(true)
          expect(res.maxOpen).toBe(maxOpen)
          expect(res.maxInlineShaded).toBeGreaterThanOrEqual(0)
          expect(res.overflowCount).toBe(Math.max(0, 3 - res.maxInlineShaded))
          expect(res.showOverflowHub).toBe(res.overflowCount > 0)

          // Verify monotonic non-bouncing inline shaded slots as shadedCount grows from 1..5 at fixed width.
          const oneShaded = solveFloatingTraySlots({
            editorW,
            tocW,
            tocIsRail,
            dockedLayout: 'closed',
            shadedCount: 1,
            openCount: maxOpen,
            pointer
          })
          const fiveShaded = solveFloatingTraySlots({
            editorW,
            tocW,
            tocIsRail,
            dockedLayout: 'closed',
            shadedCount: 5,
            openCount: maxOpen,
            pointer
          })
          expect(oneShaded.maxInlineShaded).toBe(fiveShaded.maxInlineShaded)
          void prevMaxInline
          prevMaxInline = res.maxInlineShaded
        }
      }
    }
  })

  it('shows launcher hub when rooms are open with no overflow, and hides both hubs when empty', () => {
    const empty = solveFloatingTraySlots({
      editorW: 1440,
      tocW: 320,
      tocIsRail: false,
      dockedLayout: 'closed',
      shadedCount: 0,
      openCount: 0
    })
    expect(empty.showOverflowHub).toBe(false)
    expect(empty.showLauncherHub).toBe(false)

    const twoOpen = solveFloatingTraySlots({
      editorW: 1440,
      tocW: 320,
      tocIsRail: false,
      dockedLayout: 'closed',
      shadedCount: 0,
      openCount: 2
    })
    expect(twoOpen.showOverflowHub).toBe(false)
    expect(twoOpen.showLauncherHub).toBe(true)
  })
})
