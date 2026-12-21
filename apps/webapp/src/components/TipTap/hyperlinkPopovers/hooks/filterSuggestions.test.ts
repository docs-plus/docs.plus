import { filterSuggestions, isUrlShaped } from './filterSuggestions'

const headings = [
  {
    kind: 'heading' as const,
    id: 'h1',
    title: 'Setup Guide',
    level: 1 as const
  },
  {
    kind: 'heading' as const,
    id: 'h2',
    title: 'Setup Helpers',
    level: 2 as const
  },
  {
    kind: 'heading' as const,
    id: 'h3',
    title: 'Run tests',
    level: 1 as const
  }
]

const documents = [
  {
    kind: 'document' as const,
    id: 'd1',
    slug: 'q3-roadmap',
    title: 'Q3 Engineering Plan'
  },
  {
    kind: 'document' as const,
    id: 'd2',
    slug: 'setup-handbook',
    title: 'Setup Handbook',
    badge: 'Shared' as const
  }
]

const bookmarks = [
  {
    kind: 'bookmark' as const,
    id: 'b1',
    title: 'Setup notes',
    messageId: 'm1',
    channelId: 'c1',
    archived: false,
    createdAt: '2026-04-01'
  }
]

describe('isUrlShaped', () => {
  it.each([
    ['https://example.com', true],
    ['http://x.y', true],
    ['mailto:a@b.com', true],
    ['ftp://server', true],
    ['example.com', true],
    ['docs.plus/roadmap', true],
    ['docs.plus/q3-spec?h=foo#top', true],
    ['localhost:3000/editor', true],
    ['setup', false],
    ['roadmap', false],
    ['q3 spec', false],
    ['v2.0', false],
    ['2.4.1', false],
    ['foo. bar', false],
    ['', false],
    ['  ', false]
  ])('returns %p for %p', (input, expected) => {
    expect(isUrlShaped(input)).toBe(expected)
  })
})

describe('filterSuggestions', () => {
  it('returns everything unfiltered when query is empty', () => {
    const out = filterSuggestions({ query: '', headings, documents: [], bookmarks })
    expect(out.headings).toHaveLength(3)
    expect(out.bookmarks).toHaveLength(1)
  })

  it('returns everything unfiltered when query is URL-shaped', () => {
    const out = filterSuggestions({
      query: 'https://example.com',
      headings,
      documents: [],
      bookmarks
    })
    expect(out.headings).toHaveLength(3)
    expect(out.bookmarks).toHaveLength(1)
  })

  it('filters by case-insensitive substring on title', () => {
    const out = filterSuggestions({ query: 'setup', headings, documents: [], bookmarks })
    expect(out.headings.map((h) => h.id)).toEqual(['h1', 'h2'])
    expect(out.bookmarks.map((b) => b.id)).toEqual(['b1'])
  })

  it('ranks starts-with matches above contains matches', () => {
    const out = filterSuggestions({
      query: 'setup',
      headings: [
        { ...headings[1] },
        { ...headings[0] },
        {
          kind: 'heading' as const,
          id: 'h4',
          title: 'New setup notes',
          level: 1 as const
        }
      ],
      documents: [],
      bookmarks: []
    })
    expect(out.headings.map((h) => h.id)).toEqual(['h2', 'h1', 'h4'])
  })

  it('ranks exact > prefix > word-boundary > substring > subsequence and returns matchedRanges', () => {
    const out = filterSuggestions({
      query: 'spec',
      headings: [
        { kind: 'heading', id: 'subseq', title: 'Speech', level: 2 },
        { kind: 'heading', id: 'substr', title: 'Inspector', level: 2 },
        { kind: 'heading', id: 'boundary', title: 'Q3 Spec Review', level: 2 },
        { kind: 'heading', id: 'prefix', title: 'Specs Overview', level: 2 },
        { kind: 'heading', id: 'exact', title: 'Spec', level: 2 }
      ],
      documents: [],
      bookmarks: []
    })
    expect(out.headings.map((h) => h.id)).toEqual([
      'exact',
      'prefix',
      'boundary',
      'substr',
      'subseq'
    ])
    expect(out.headings[0].matchedRanges).toEqual([[0, 4]])
    expect(out.headings[2].matchedRanges).toEqual([[3, 7]])
  })

  it('supports acronym and compact subsequence matching while rejecting scattered noise', () => {
    const acronym = filterSuggestions({
      query: 'sg',
      headings,
      documents: [],
      bookmarks: []
    })
    expect(acronym.headings.map((h) => h.id)).toEqual(['h1'])
    expect(acronym.headings[0].matchedRanges).toEqual([
      [0, 1],
      [6, 7]
    ])

    const compact = filterSuggestions({
      query: 'rdmp',
      headings: [{ kind: 'heading', id: 'r1', title: 'Roadmap', level: 1 }],
      documents: [],
      bookmarks: []
    })
    expect(compact.headings.map((h) => h.id)).toEqual(['r1'])
    expect(compact.headings[0].matchedRanges).toEqual([
      [0, 1],
      [3, 5],
      [6, 7]
    ])

    const noise = filterSuggestions({
      query: 'not a valid url',
      headings,
      documents,
      bookmarks
    })
    expect(noise.headings).toEqual([])
    expect(noise.documents).toEqual([])
    expect(noise.bookmarks).toEqual([])
  })

  it('matches documents by both title and slug without mis-highlighting slug-only hits', () => {
    const bySlug = filterSuggestions({
      query: 'roadmap',
      headings: [],
      documents,
      bookmarks: []
    })
    expect(bySlug.documents.map((d) => d.id)).toEqual(['d1'])
    expect(bySlug.documents[0].matchedRanges).toEqual([])

    const byTitle = filterSuggestions({
      query: 'setup',
      headings: [],
      documents,
      bookmarks: []
    })
    expect(byTitle.documents.map((d) => d.id)).toEqual(['d2'])
    expect(byTitle.documents[0].matchedRanges).toEqual([[0, 5]])
  })

  it('preserves TOC input order within equal tiers and matches camelCase word boundaries', () => {
    const out = filterSuggestions({
      query: 'case',
      headings: [
        { kind: 'heading', id: 'h-sub', title: 'Suitcase', level: 2 },
        { kind: 'heading', id: 'h-camel', title: 'camelCaseHelper', level: 2 },
        { kind: 'heading', id: 'h-sep', title: 'Test Case', level: 2 }
      ],
      documents: [],
      bookmarks: []
    })
    expect(out.headings.map((h) => h.id)).toEqual(['h-camel', 'h-sep', 'h-sub'])
    expect(out.headings[0].matchedRanges).toEqual([[5, 9]])
  })

  it('matches multi-word queries across non-adjacent words', () => {
    const out = filterSuggestions({
      query: 'q3 plan',
      headings: [],
      documents,
      bookmarks: []
    })
    expect(out.documents.map((d) => d.id)).toEqual(['d1'])
    expect(out.documents[0].matchedRanges).toEqual([
      [0, 2],
      [15, 19]
    ])
  })
})
