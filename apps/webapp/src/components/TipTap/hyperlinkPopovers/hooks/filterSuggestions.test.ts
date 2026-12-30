import { filterSuggestions, isUrlShaped } from './filterSuggestions'

const headings = [
  {
    kind: 'heading' as const,
    id: 'h1',
    title: 'Setup Guide'
  },
  {
    kind: 'heading' as const,
    id: 'h2',
    title: 'Setup Helpers'
  },
  {
    kind: 'heading' as const,
    id: 'h3',
    title: 'Run tests'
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
    ['tel:+15551234', true],
    ['slack://channel?team=x', true],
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
          title: 'New setup notes'
        }
      ],
      documents: [],
      bookmarks: []
    })
    expect(out.headings.map((h) => h.id)).toEqual(['h2', 'h1', 'h4'])
  })

  it('falls back to a word-start subsequence for a typed title', () => {
    const out = filterSuggestions({ query: 'sg', headings, documents: [], bookmarks: [] })
    expect(out.headings.map((h) => h.id)).toEqual(['h1'])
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
})
