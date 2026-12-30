import { parseCommandJumpQuery, rankCommandJumpEntries } from './commandJumpSearch'
import type { CommandJumpSearchTarget } from './types'

describe('parseCommandJumpQuery', () => {
  it('parses #, @, >, and ? scope prefixes with optional spacing', () => {
    expect(parseCommandJumpQuery('# architecture')).toEqual({
      scope: 'headings',
      query: 'architecture'
    })
    expect(parseCommandJumpQuery('@unread')).toEqual({
      scope: 'channels',
      query: 'unread'
    })
    expect(parseCommandJumpQuery('  > theme  ')).toEqual({
      scope: 'commands',
      query: 'theme'
    })
    expect(parseCommandJumpQuery('? roadmap')).toEqual({
      scope: 'filter',
      query: 'roadmap'
    })
  })

  it('defaults to all scope for plain and empty queries', () => {
    expect(parseCommandJumpQuery('')).toEqual({ scope: 'all', query: '' })
    expect(parseCommandJumpQuery('   ')).toEqual({ scope: 'all', query: '' })
    expect(parseCommandJumpQuery('sprint plan')).toEqual({
      scope: 'all',
      query: 'sprint plan'
    })
  })
})

describe('rankCommandJumpEntries', () => {
  const rank = (query: string, target: CommandJumpSearchTarget) =>
    rankCommandJumpEntries(
      [target],
      query,
      (entry) => entry,
      ({ label }, ranges) => ({ key: label, label, ranges, run: () => {} })
    ).map(({ label, ranges }) => ({ label, ranges }))

  it('matches words across the slug and the subtitle, and drops a row that misses a word', () => {
    const target = {
      label: 'Architecture Notes',
      slug: 'q4-roadmap',
      subtitle: 'Backend API'
    }
    expect(rank('q4 api', target)).toEqual([{ label: 'Architecture Notes', ranges: [] }])
    expect(rank('q4 missing', target)).toEqual([])
  })

  it('matches custom slugs even when a document has a different title', () => {
    expect(rank('roadmap-2026', { label: 'Q4 Execution Plan', slug: 'roadmap-2026' })).toEqual([
      { label: 'Q4 Execution Plan', ranges: [] }
    ])
  })
})
