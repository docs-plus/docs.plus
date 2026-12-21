import {
  getCommandJumpRecents,
  parseCommandJumpQuery,
  recordCommandJumpRecent,
  resetCommandJumpRecents,
  scoreCommandJumpMatch
} from './commandJumpSearch'

describe('parseCommandJumpQuery', () => {
  it('parses #, @, >, and ? scope prefixes with optional spacing', () => {
    expect(parseCommandJumpQuery('# architecture')).toEqual({
      scope: 'headings',
      raw: '# architecture',
      query: 'architecture'
    })
    expect(parseCommandJumpQuery('@unread')).toEqual({
      scope: 'channels',
      raw: '@unread',
      query: 'unread'
    })
    expect(parseCommandJumpQuery('  > theme  ')).toEqual({
      scope: 'commands',
      raw: '> theme',
      query: 'theme'
    })
    expect(parseCommandJumpQuery('? roadmap')).toEqual({
      scope: 'filter',
      raw: '? roadmap',
      query: 'roadmap'
    })
  })

  it('defaults to all scope for plain and empty queries', () => {
    expect(parseCommandJumpQuery('')).toEqual({ scope: 'all', raw: '', query: '' })
    expect(parseCommandJumpQuery('   ')).toEqual({ scope: 'all', raw: '', query: '' })
    expect(parseCommandJumpQuery('sprint plan')).toEqual({
      scope: 'all',
      raw: 'sprint plan',
      query: 'sprint plan'
    })
  })
})

describe('scoreCommandJumpMatch', () => {
  it('ranks exact > prefix > word-boundary (including camelCase) > contiguous substring > multi-token > fuzzy subsequence', () => {
    const exact = scoreCommandJumpMatch('filter', { label: 'Filter' })
    const prefix = scoreCommandJumpMatch('filter', { label: 'Filter sections' })
    const wordBoundary = scoreCommandJumpMatch('filter', { label: 'Reset filter' })
    const camelBoundary = scoreCommandJumpMatch('filter', { label: 'quickFilterPanel' })
    const substring = scoreCommandJumpMatch('filter', { label: 'Prefilter list' })
    const multiToken = scoreCommandJumpMatch('list pre', { label: 'Prefilter list' })
    const fuzzy = scoreCommandJumpMatch('fltr', { label: 'Filter' })

    expect(exact).not.toBeNull()
    expect(prefix).not.toBeNull()
    expect(wordBoundary).not.toBeNull()
    expect(camelBoundary).not.toBeNull()
    expect(substring).not.toBeNull()
    expect(multiToken).not.toBeNull()
    expect(fuzzy).not.toBeNull()

    expect(exact!.score).toBeGreaterThan(prefix!.score)
    expect(prefix!.score).toBeGreaterThan(wordBoundary!.score)
    expect(prefix!.score).toBeGreaterThan(camelBoundary!.score)
    expect(camelBoundary!.score).toBeGreaterThan(substring!.score)
    expect(substring!.score).toBeGreaterThan(multiToken!.score)
    expect(multiToken!.score).toBeGreaterThan(fuzzy!.score)

    expect(exact!.ranges).toEqual([[0, 6]])
    expect(prefix!.ranges).toEqual([[0, 6]])
    expect(wordBoundary!.ranges).toEqual([[6, 12]])
    expect(camelBoundary!.ranges).toEqual([[5, 11]])
    expect(substring!.ranges).toEqual([[3, 9]])
    expect(fuzzy!.ranges).toEqual([
      [0, 1],
      [2, 4],
      [5, 6]
    ])
  })

  it('matches multi-token queries across label, keywords, slug, and subtitle below contiguous substring', () => {
    const contiguousPhrase = scoreCommandJumpMatch('dark theme', {
      label: 'Flip light / dark theme',
      keywords: ['appearance']
    })
    expect(contiguousPhrase).not.toBeNull()
    expect(contiguousPhrase!.score).toBeGreaterThan(700)
    expect(contiguousPhrase!.ranges).toEqual([[13, 23]])

    const contiguousSubstring = scoreCommandJumpMatch('ark them', {
      label: 'Flip light / dark theme',
      keywords: ['appearance']
    })
    expect(contiguousSubstring).not.toBeNull()
    expect(contiguousSubstring!.ranges).toEqual([[14, 22]])

    const nonContiguousTokens = scoreCommandJumpMatch('theme flip', {
      label: 'Flip light / dark theme',
      keywords: ['appearance']
    })
    expect(nonContiguousTokens).not.toBeNull()
    expect(nonContiguousTokens!.score).toBeLessThan(contiguousPhrase!.score)
    expect(nonContiguousTokens!.score).toBeLessThan(contiguousSubstring!.score)
    expect(nonContiguousTokens!.ranges).toEqual([
      [0, 4],
      [18, 23]
    ])

    const crossField = scoreCommandJumpMatch('q4 api', {
      label: 'Architecture Notes',
      slug: 'q4-roadmap',
      subtitle: 'Backend API'
    })
    expect(crossField).not.toBeNull()
    expect(crossField!.score).toBeGreaterThan(350)
    expect(crossField!.ranges).toEqual([])

    expect(
      scoreCommandJumpMatch('q4 missing', {
        label: 'Architecture Notes',
        slug: 'q4-roadmap'
      })
    ).toBeNull()
  })

  it('matches custom slugs even when a document has a different title', () => {
    const slugMatch = scoreCommandJumpMatch('roadmap-2026', {
      label: 'Q4 Execution Plan',
      slug: 'roadmap-2026'
    })
    expect(slugMatch).not.toBeNull()
    expect(slugMatch!.score).toBeGreaterThan(900)
    expect(slugMatch!.ranges).toEqual([])
  })

  it('requires at least 2 characters and guards subsequence matches with maxSpan anti-noise', () => {
    expect(scoreCommandJumpMatch('z', { label: 'Filter' })).toBeNull()
    expect(scoreCommandJumpMatch('xz', { label: 'Xylophone beta gamma epsilon quartz' })).toBeNull()
    expect(scoreCommandJumpMatch('fs', { label: 'Filter sections' })).toEqual({
      score: expect.any(Number),
      ranges: [
        [0, 1],
        [7, 8]
      ]
    })
  })
})

describe('session recent memory', () => {
  beforeEach(() => {
    resetCommandJumpRecents()
  })

  it('keeps at most 3 unique keys ordered most-recent first', () => {
    recordCommandJumpRecent('place:find')
    recordCommandJumpRecent('pad:1')
    recordCommandJumpRecent('place:filter')
    recordCommandJumpRecent('pad:2')
    expect(getCommandJumpRecents()).toEqual(['pad:2', 'place:filter', 'pad:1'])

    recordCommandJumpRecent('pad:1')
    expect(getCommandJumpRecents()).toEqual(['pad:1', 'pad:2', 'place:filter'])
  })
})
