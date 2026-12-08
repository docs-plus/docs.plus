import { solveSmartBreadcrumb } from './solveSmartBreadcrumb'

type Crumb = { id: string; text: string }

// Deterministic 10px/char measure for exact pixel boundary assertions.
const fixedMeasure = (text: string) => text.length * 10

const DEEP_PATH: Crumb[] = [
  { id: 'doc', text: 'Architecture' }, // 120 + 10 = 130
  { id: 'h2', text: 'Phase A' }, // 70 + 10 = 80
  { id: 'h3', text: 'Toolbar' }, // 70 + 10 = 80
  { id: 'h4', text: 'Twin Capsules' } // 130 + 10 = 140
]

describe('solveSmartBreadcrumb', () => {
  it('returns empty or single-item paths untouched', () => {
    expect(solveSmartBreadcrumb([], 200, { measureText: fixedMeasure })).toEqual({
      hidden: [],
      visible: []
    })
    const single = [{ id: 'h1', text: 'Only heading' }]
    expect(solveSmartBreadcrumb(single, 80, { measureText: fixedMeasure })).toEqual({
      hidden: [],
      visible: single
    })
  })

  it('keeps the entire path when every ancestor and the full leaf fit (Pass A)', () => {
    // 130 + 80 + 80 + 140 + 3 * 14 = 472px
    const result = solveSmartBreadcrumb(DEEP_PATH, 472, {
      measureText: fixedMeasure,
      maxCrumbPx: 204
    })
    expect(result.hidden).toEqual([])
    expect(result.visible.map((c) => c.id)).toEqual(['doc', 'h2', 'h3', 'h4'])
  })

  it('folds earliest ancestors left-to-right while protecting the full leaf', () => {
    // Pass A needs 472px. At 380px:
    // overflowW = 24 + 14 = 38; leafProtected = 140; remaining = 380 - 38 - 140 = 202.
    // h3 needs 80 + 14 = 94 (rem 108); h2 needs 80 + 14 = 94 (rem 14).
    // Only stack[0] ('doc') folds into `···`.
    const foldOne = solveSmartBreadcrumb(DEEP_PATH, 380, {
      measureText: fixedMeasure,
      maxCrumbPx: 204
    })
    expect(foldOne.hidden.map((c) => c.id)).toEqual(['doc'])
    expect(foldOne.visible.map((c) => c.id)).toEqual(['h2', 'h3', 'h4'])

    // At 300px: remaining = 300 - 38 - 140 = 122.
    // h3 fits (94, rem 28); h2 does not (needs 94).
    const foldTwo = solveSmartBreadcrumb(DEEP_PATH, 300, {
      measureText: fixedMeasure,
      maxCrumbPx: 204
    })
    expect(foldTwo.hidden.map((c) => c.id)).toEqual(['doc', 'h2'])
    expect(foldTwo.visible.map((c) => c.id)).toEqual(['h3', 'h4'])
  })

  it('folds all ancestors on narrow containers so the leaf keeps full priority', () => {
    const narrow = solveSmartBreadcrumb(DEEP_PATH, 190, {
      measureText: fixedMeasure,
      maxCrumbPx: 164
    })
    expect(narrow.hidden.map((c) => c.id)).toEqual(['doc', 'h2', 'h3'])
    expect(narrow.visible.map((c) => c.id)).toEqual(['h4'])
  })

  it('reserves extra overflow button width for coarse pointers', () => {
    // At 274px:
    // Fine: overflowW = 38, leaf = 140, rem = 96 >= 94 (h3 fits).
    // Coarse: overflowW = 42, leaf = 140, rem = 92 < 94 (h3 folds too).
    const fine = solveSmartBreadcrumb(DEEP_PATH, 274, {
      measureText: fixedMeasure,
      isCoarsePointer: false
    })
    const coarse = solveSmartBreadcrumb(DEEP_PATH, 274, {
      measureText: fixedMeasure,
      isCoarsePointer: true
    })
    expect(fine.visible.map((c) => c.id)).toEqual(['h3', 'h4'])
    expect(coarse.visible.map((c) => c.id)).toEqual(['h4'])
  })
})
