import { solveSmartBreadcrumb } from './solveSmartBreadcrumb'

type Crumb = { id: string; text: string }

// Deterministic 10px/char measure for exact pixel boundary assertions (pill pad = 12px, chevron = 14px).
const fixedMeasure = (text: string) => text.length * 10

const DEEP_PATH: Crumb[] = [
  { id: 'doc', text: 'Architecture' }, // 132
  { id: 'h2', text: 'Phase A' }, // 82
  { id: 'h3', text: 'Toolbar' }, // 82
  { id: 'h4', text: 'Twin Capsules' } // 142
]

describe('solveSmartBreadcrumb', () => {
  it('returns empty or single-item paths with accurate truncation flag', () => {
    expect(solveSmartBreadcrumb([], 200, { measureText: fixedMeasure })).toEqual({
      hidden: [],
      visible: []
    })

    const single: Crumb[] = [{ id: 'h1', text: 'Only heading' }]
    expect(solveSmartBreadcrumb(single, 150, { measureText: fixedMeasure })).toEqual({
      hidden: [],
      visible: [{ item: single[0], maxWidthPx: undefined, truncated: false }]
    })
    expect(solveSmartBreadcrumb(single, 80, { measureText: fixedMeasure })).toEqual({
      hidden: [],
      visible: [{ item: single[0], maxWidthPx: 80, truncated: true }]
    })
  })

  it('shows the entire path untruncated on wide bars with zero artificial per-crumb cap', () => {
    const verbosePath: Crumb[] = [
      { id: 'doc', text: 'A Very Long Document Architecture Specification' },
      { id: 'h2', text: 'Responsive Layout & Breadcrumb Design' },
      { id: 'h3', text: 'New heading on!' }
    ]
    const result = solveSmartBreadcrumb(verbosePath, 1054, { measureText: fixedMeasure })
    expect(result.hidden).toEqual([])
    expect(result.visible).toEqual(
      verbosePath.map((item) => ({ item, maxWidthPx: undefined, truncated: false }))
    )
  })

  it('trims only long crumbs via water-filling before folding any ancestor', () => {
    const mixed: Crumb[] = [
      { id: 'doc', text: 'API' }, // 42
      { id: 'h2', text: 'Very Long Ancestor One' }, // 232
      { id: 'h3', text: 'Very Long Ancestor Two' }, // 232
      { id: 'h4', text: 'Overview' } // 92
    ]
    const result = solveSmartBreadcrumb(mixed, 460, { measureText: fixedMeasure })
    expect(result.hidden).toEqual([])
    expect(result.visible.map((c) => [c.item.id, c.maxWidthPx, c.truncated])).toEqual([
      ['doc', undefined, false],
      ['h2', 142, true],
      ['h3', 142, true],
      ['h4', undefined, false]
    ])
  })

  it('protects the active leaf with a head-start bias without starving ancestors on huge leaves', () => {
    const hugeLeafPath: Crumb[] = [
      { id: 'doc', text: 'A'.repeat(28) },
      { id: 'h2', text: 'B'.repeat(22) },
      { id: 'h3', text: 'C'.repeat(58) }
    ]
    const result = solveSmartBreadcrumb(hugeLeafPath, 700, { measureText: fixedMeasure })
    expect(result.hidden).toEqual([])
    expect(result.visible.map((c) => [c.item.id, c.maxWidthPx])).toEqual([
      ['doc', 202],
      ['h2', 203],
      ['h3', 267]
    ])
  })

  it('transitions from trim-all to folding leftmost ancestors at the exact readable floor boundary', () => {
    // minTotal(k = 0) = 80 + 80 + 80 + 142 + 3 * 14 = 424px.
    const atFloor = solveSmartBreadcrumb(DEEP_PATH, 424, { measureText: fixedMeasure })
    expect(atFloor.hidden).toEqual([])
    expect(atFloor.visible.map((c) => [c.item.id, c.maxWidthPx])).toEqual([
      ['doc', 80],
      ['h2', 80],
      ['h3', 80],
      ['h4', undefined]
    ])

    const foldOne = solveSmartBreadcrumb(DEEP_PATH, 423, { measureText: fixedMeasure })
    expect(foldOne.hidden.map((c) => c.id)).toEqual(['doc'])
    expect(foldOne.visible.map((c) => [c.item.id, c.truncated])).toEqual([
      ['h2', false],
      ['h3', false],
      ['h4', false]
    ])

    const foldTwo = solveSmartBreadcrumb(DEEP_PATH, 371, { measureText: fixedMeasure })
    expect(foldTwo.hidden.map((c) => c.id)).toEqual(['doc', 'h2'])
    expect(foldTwo.visible.map((c) => [c.item.id, c.truncated])).toEqual([
      ['h3', false],
      ['h4', false]
    ])

    const foldAll = solveSmartBreadcrumb(DEEP_PATH, 200, { measureText: fixedMeasure })
    expect(foldAll.hidden.map((c) => c.id)).toEqual(['doc', 'h2', 'h3'])
    expect(foldAll.visible.map((c) => [c.item.id, c.truncated])).toEqual([['h4', false]])
  })

  it('never replaces a lone short root with `···` when folding saves less than minSingleFoldSavingsPx', () => {
    const shortRoot: Crumb[] = [
      { id: 'doc', text: 'API' }, // 42px; savings over 28px `···` = 14px < 16px
      { id: 'h2', text: 'Very Long Leaf Heading Name' }
    ]
    const narrow = solveSmartBreadcrumb(shortRoot, 180, { measureText: fixedMeasure })
    expect(narrow.hidden).toEqual([])
    expect(narrow.visible.map((c) => c.item.id)).toEqual(['doc', 'h2'])
    expect(narrow.visible[0].truncated).toBe(false)

    const longRoot: Crumb[] = [
      { id: 'doc', text: 'Architecture' },
      { id: 'h2', text: 'Very Long Leaf Heading Name' }
    ]
    expect(solveSmartBreadcrumb(longRoot, 250, { measureText: fixedMeasure }).hidden).toEqual([])
    expect(
      solveSmartBreadcrumb(longRoot, 200, { measureText: fixedMeasure }).hidden.map((c) => c.id)
    ).toEqual(['doc'])
  })

  it('skips futile k=1 on multi-ancestor paths starting with a tiny root', () => {
    const tinyRootDeep: Crumb[] = [
      { id: 'doc', text: 'Go' }, // 32px; savings = 4px < 16px
      { id: 'h2', text: 'Authentication' },
      { id: 'h3', text: 'Token Refresh' }
    ]
    expect(solveSmartBreadcrumb(tinyRootDeep, 280, { measureText: fixedMeasure }).hidden).toEqual(
      []
    )
    expect(
      solveSmartBreadcrumb(tinyRootDeep, 270, { measureText: fixedMeasure }).hidden.map((c) => c.id)
    ).toEqual(['doc', 'h2'])
  })

  it('accounts for larger overflow trigger width on coarse pointers', () => {
    const fine = solveSmartBreadcrumb(DEEP_PATH, 280, {
      measureText: fixedMeasure,
      isCoarsePointer: false
    })
    const coarse = solveSmartBreadcrumb(DEEP_PATH, 280, {
      measureText: fixedMeasure,
      isCoarsePointer: true
    })
    expect(fine.visible.map((c) => c.item.id)).toEqual(['h3', 'h4'])
    expect(coarse.visible.map((c) => c.item.id)).toEqual(['h4'])
  })

  it('conserves width budget and stays monotonic across all container widths (0..900px)', () => {
    const paths: Crumb[][] = [
      DEEP_PATH,
      [
        { id: 'doc', text: 'A' },
        { id: 'h2', text: 'Very Long Middle Section' },
        { id: 'h3', text: 'Current Heading' }
      ],
      [
        { id: 'doc', text: '' },
        { id: 'h2', text: 'Heading With Empty Root' }
      ]
    ]

    for (const path of paths) {
      let prevHiddenCount = path.length
      for (let avail = 0; avail <= 900; avail += 3) {
        const res = solveSmartBreadcrumb(path, avail, { measureText: fixedMeasure })
        expect(res.hidden.length).toBeLessThanOrEqual(prevHiddenCount)
        prevHiddenCount = res.hidden.length

        const overhead = (res.hidden.length > 0 ? 42 : 0) + Math.max(0, res.visible.length - 1) * 14
        let usedContent = 0
        for (const crumb of res.visible) {
          const nat = fixedMeasure(crumb.item.text) + 12
          if (crumb.maxWidthPx !== undefined) {
            expect(crumb.maxWidthPx).toBeGreaterThanOrEqual(0)
            expect(crumb.maxWidthPx).toBeLessThan(nat)
            usedContent += crumb.maxWidthPx
          } else {
            expect(crumb.truncated).toBe(false)
            usedContent += nat
          }
        }
        if (avail >= overhead) {
          expect(overhead + usedContent).toBeLessThanOrEqual(avail)
        }
      }
    }
  })
})
