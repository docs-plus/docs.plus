import {
  type MatchRange,
  mergeMatchRanges,
  rankFuzzyItems,
  scoreFuzzyText,
  scoreMultiFieldMatch,
  sliceHighlightSegments
} from './fuzzySearch'
import { createSessionRecents } from './sessionRecents'

describe('mergeMatchRanges', () => {
  it('sorts, merges overlapping/adjacent ranges, drops invalid ranges, and does not mutate input tuples', () => {
    const input: MatchRange[] = [
      [5, 8],
      [0, 2],
      [2, 4],
      [3, 6],
      [10, 10],
      [9, 7]
    ]
    const snapshot = input.map(([s, e]) => [s, e])

    expect(mergeMatchRanges(input)).toEqual([[0, 8]])
    expect(input).toEqual(snapshot)
  })
})

describe('sliceHighlightSegments', () => {
  it('splits text into plain and matched segments and clamps out-of-bounds or unsorted ranges', () => {
    expect(sliceHighlightSegments('', [[0, 1]])).toEqual([])
    expect(sliceHighlightSegments('Filter')).toEqual([{ text: 'Filter', matched: false }])
    expect(sliceHighlightSegments('Filter', [])).toEqual([{ text: 'Filter', matched: false }])
    expect(sliceHighlightSegments('Filter', [[0, 6]])).toEqual([{ text: 'Filter', matched: true }])
    expect(
      sliceHighlightSegments('Filter', [
        [5, 6],
        [0, 1],
        [2, 4]
      ])
    ).toEqual([
      { text: 'F', matched: true },
      { text: 'i', matched: false },
      { text: 'lt', matched: true },
      { text: 'e', matched: false },
      { text: 'r', matched: true }
    ])
    expect(
      sliceHighlightSegments('abc', [
        [-4, 2],
        [1, 99]
      ])
    ).toEqual([{ text: 'abc', matched: true }])
    expect(sliceHighlightSegments('abc', [[10, 20]])).toEqual([{ text: 'abc', matched: false }])
  })
})

describe('scoreFuzzyText & scoreMultiFieldMatch (Q3=A unified precedence)', () => {
  it('enforces exact > prefix > word-start (separator & camelCase) > contiguous substring > multi-token > subsequence', () => {
    const exact = scoreFuzzyText('case', 'Case')
    const prefix = scoreFuzzyText('case', 'Case study')
    const sepWordStart = scoreFuzzyText('case', 'Test case')
    const camelWordStart = scoreFuzzyText('case', 'camelCaseHelper')
    const substring = scoreFuzzyText('case', 'Showcase')
    const multiToken = scoreFuzzyText('study case', 'Case study')
    const acronym = scoreFuzzyText('cch', 'camelCaseHelper')
    const compactSubseq = scoreFuzzyText('rdmp', 'Roadmap')

    expect(exact).not.toBeNull()
    expect(prefix).not.toBeNull()
    expect(sepWordStart).not.toBeNull()
    expect(camelWordStart).not.toBeNull()
    expect(substring).not.toBeNull()
    expect(multiToken).not.toBeNull()
    expect(acronym).not.toBeNull()
    expect(compactSubseq).not.toBeNull()

    expect(exact!.score).toBeGreaterThan(prefix!.score)
    expect(prefix!.score).toBeGreaterThan(sepWordStart!.score)
    expect(prefix!.score).toBeGreaterThan(camelWordStart!.score)
    expect(camelWordStart!.score).toBeGreaterThan(substring!.score)
    expect(substring!.score).toBeGreaterThan(multiToken!.score)
    expect(multiToken!.score).toBeGreaterThan(acronym!.score)
    expect(acronym!.score).toBeGreaterThan(compactSubseq!.score)

    expect(camelWordStart!.ranges).toEqual([[5, 9]])
    expect(substring!.ranges).toEqual([[4, 8]])
    expect(multiToken!.ranges).toEqual([
      [0, 4],
      [5, 10]
    ])
    expect(acronym!.ranges).toEqual([
      [0, 1],
      [5, 6],
      [9, 10]
    ])
    expect(compactSubseq!.ranges).toEqual([
      [0, 1],
      [3, 5],
      [6, 7]
    ])
  })

  it('ranks contiguous substring strictly above scattered multi-token match', () => {
    const contiguous = scoreFuzzyText('dark them', 'Flip light / xdark themz')
    const scattered = scoreFuzzyText('dark them', 'them light / dark')

    expect(contiguous).not.toBeNull()
    expect(scattered).not.toBeNull()
    expect(contiguous!.score).toBeGreaterThan(scattered!.score)
    expect(contiguous!.ranges).toEqual([[14, 23]])
    expect(scattered!.ranges).toEqual([
      [0, 4],
      [13, 17]
    ])
  })

  it('guards compact subsequence with maxSpan anti-noise while allowing word-start acronyms', () => {
    // Non-word-start scattered letters with span > maxSpan(8) -> rejected.
    expect(scoreFuzzyText('xz', 'Xylophone beta gamma epsilon quartz')).toBeNull()
    expect(scoreFuzzyText('fltr', 'Foo long intervening words then bar baz tr')).toBeNull()
    // Single character never subsequence-matches.
    expect(scoreFuzzyText('z', 'Filter')).toBeNull()

    // Word-start acronyms work across long words.
    const acronym = scoreFuzzyText('sg', 'Supercalifragilistic Guide')
    expect(acronym).not.toBeNull()
    expect(acronym!.ranges).toEqual([
      [0, 1],
      [21, 22]
    ])
  })

  it('keeps secondary-only hits unhighlighted and preserves order in stable tieBreak mode', () => {
    const slugOnly = scoreMultiFieldMatch('roadmap', [
      { text: 'Q3 Engineering Plan', penalty: 0, highlight: true, fuzzy: true },
      { text: 'q3-roadmap', penalty: 50, fuzzy: true }
    ])
    expect(slugOnly).not.toBeNull()
    expect(slugOnly!.ranges).toEqual([])

    const crossField = scoreMultiFieldMatch('q3 api', [
      { text: 'Architecture Notes', penalty: 0, highlight: true, fuzzy: true },
      { text: 'q3-roadmap', penalty: 60, fuzzy: true },
      { text: 'Backend API', penalty: 85 }
    ])
    expect(crossField).not.toBeNull()
    expect(crossField!.ranges).toEqual([])

    // Stable tieBreak gives equal scores to equal-tier matches regardless of string length.
    const longer = scoreFuzzyText('setup', 'Setup Helpers', { tieBreak: 'stable' })
    const shorter = scoreFuzzyText('setup', 'Setup Guide', { tieBreak: 'stable' })
    expect(longer!.score).toBe(shorter!.score)
  })

  it('keeps emoji surrogate pairs atomic in subsequence matching and highlight slicing', () => {
    const title = 'Q3 🔥 🚀'
    const hit = scoreFuzzyText('q3🚀', title)
    expect(hit).not.toBeNull()
    expect(hit!.ranges).toEqual([
      [0, 2],
      [6, 8]
    ])

    const segments = sliceHighlightSegments(title, hit!.ranges)
    expect(segments).toEqual([
      { text: 'Q3', matched: true },
      { text: ' 🔥 ', matched: false },
      { text: '🚀', matched: true }
    ])
    // Zero unpaired surrogates across every emitted segment (including malformed direct slices).
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    for (const seg of segments) {
      expect(loneSurrogate.test(seg.text)).toBe(false)
    }
    for (const seg of sliceHighlightSegments(title, [[4, 7]])) {
      expect(loneSurrogate.test(seg.text)).toBe(false)
    }
  })

  it('maps case-folding length-expanding characters (e.g. Turkish İ) back to original text offsets', () => {
    const city = 'İstanbul'
    const subHit = scoreFuzzyText('stan', city)
    expect(subHit).not.toBeNull()
    expect(sliceHighlightSegments(city, subHit!.ranges)).toEqual([
      { text: 'İ', matched: false },
      { text: 'stan', matched: true },
      { text: 'bul', matched: false }
    ])

    const tailHit = scoreFuzzyText('bul', city)
    expect(tailHit).not.toBeNull()
    expect(sliceHighlightSegments(city, tailHit!.ranges)).toEqual([
      { text: 'İstan', matched: false },
      { text: 'bul', matched: true }
    ])

    const prefixHit = scoreFuzzyText('İst', city)
    expect(prefixHit).not.toBeNull()
    expect(sliceHighlightSegments(city, prefixHit!.ranges)).toEqual([
      { text: 'İst', matched: true },
      { text: 'anbul', matched: false }
    ])

    // camelCase boundary after length-expanding İ still resolves cleanly.
    const camelHit = scoreFuzzyText('guide', 'İstanbulGuide')
    expect(camelHit).not.toBeNull()
    expect(sliceHighlightSegments('İstanbulGuide', camelHit!.ranges)).toEqual([
      { text: 'İstanbul', matched: false },
      { text: 'Guide', matched: true }
    ])
  })

  it('stays fast on long titles and pathological subsequence inputs', () => {
    const repeated = 'a'.repeat(4000)
    const t0 = performance.now()
    expect(scoreFuzzyText(`${'a'.repeat(50)}b`, repeated)).toBeNull()
    expect(scoreFuzzyText(`${'a'.repeat(30)}c`, 'ab'.repeat(250))).toBeNull()
    expect(scoreFuzzyText('ax'.repeat(15), 'ab'.repeat(250))).toBeNull()
    expect(scoreFuzzyText('x '.repeat(40), 'Setup Guide')).toBeNull()
    expect(performance.now() - t0).toBeLessThan(50)
  })
})

describe('rankFuzzyItems', () => {
  it('ranks multi-field items, preserves tie order by default, and supports custom tie-break comparators', () => {
    const items = [
      { id: 'sub', title: 'Inspector', slug: 'inspector' },
      { id: 'b', title: 'Spec Beta', slug: 'spec-beta' },
      { id: 'a', title: 'Spec Alpha', slug: 'spec-alpha' }
    ]

    const stable = rankFuzzyItems(
      items,
      'spec',
      (it) => [{ text: it.title, penalty: 0, highlight: true, fuzzy: true }],
      { tieBreak: 'stable' }
    )
    expect(stable.map((r) => r.item.id)).toEqual(['b', 'a', 'sub'])
    expect(stable[0].ranges).toEqual([[0, 4]])

    const alphabetical = rankFuzzyItems(
      items,
      'spec',
      (it) => [{ text: it.title, penalty: 0, highlight: true, fuzzy: true }],
      {
        tieBreak: 'stable',
        compare: (a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title)
      }
    )
    expect(alphabetical.map((r) => r.item.id)).toEqual(['a', 'b', 'sub'])
  })
})

describe('createSessionRecents', () => {
  it('deduplicates, keeps most-recent first, caps at maxSize, and resets cleanly', () => {
    const recents = createSessionRecents(3)
    recents.record('')
    expect(recents.list()).toEqual([])

    recents.record('a')
    recents.record('b')
    recents.record('c')
    recents.record('d')
    expect(recents.list()).toEqual(['d', 'c', 'b'])

    recents.record('b')
    expect(recents.list()).toEqual(['b', 'd', 'c'])

    recents.reset()
    expect(recents.list()).toEqual([])
  })
})
