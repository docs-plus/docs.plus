import type { LinkSuggestionState } from '../types'
import {
  initialLinkSuggestionState,
  linkSuggestionStateReducer,
  resolveHighlightIndex
} from './linkSuggestionStateReducer'

const rows = (count: number) => Array.from({ length: count }, (_, i) => `r${i}`)

const opened = (query?: string): LinkSuggestionState => initialLinkSuggestionState({ query })
const type = (state: LinkSuggestionState, query: string) =>
  linkSuggestionStateReducer(state, { type: 'QUERY_CHANGE', query })

describe('linkSuggestionStateReducer — keyboard highlight & synchronous row resolution', () => {
  const browsing = (highlightKey: string | null): LinkSuggestionState => ({
    ...opened(),
    highlightKey
  })

  it('starts with no highlight', () => {
    expect(resolveHighlightIndex(opened(), rows(3))).toBeNull()
    // The edit form opens with its link in URL, and Enter must keep it.
    expect(
      resolveHighlightIndex(initialLinkSuggestionState({ query: 'https://old.example' }), rows(3))
    ).toBeNull()
  })

  it.each([
    ['HIGHLIGHT_NEXT', 'r2', 'r0'],
    ['HIGHLIGHT_PREV', 'r0', 'r2'],
    ['HIGHLIGHT_NEXT', null, 'r0'],
    ['HIGHLIGHT_PREV', null, 'r2']
  ] as const)('%s from %p lands on %p', (type, from, to) => {
    const out = linkSuggestionStateReducer(browsing(from), { type, keys: rows(3) })
    expect(out.highlightKey).toBe(to)
  })

  it('keeps the picked item when rows land above it', () => {
    expect(resolveHighlightIndex(browsing('bookmark:b1'), ['bookmark:b1'])).toBe(0)
    expect(resolveHighlightIndex(browsing('bookmark:b1'), ['document:d1', 'bookmark:b1'])).toBe(1)
  })

  it('drops a browsing highlight when its item leaves, and falls to row 0 while searching', () => {
    expect(resolveHighlightIndex(browsing('r4'), rows(2))).toBeNull()

    let s = type(opened(), 'setup')
    s = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_LAST', keys: rows(5) })
    expect(resolveHighlightIndex(s, rows(5))).toBe(4)
    expect(resolveHighlightIndex(s, rows(2))).toBe(0)
    // Next ArrowDown steps cleanly from snapped row 0 → row 1 with no lag frame.
    const next = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_NEXT', keys: rows(2) })
    expect(resolveHighlightIndex(next, rows(2))).toBe(1)
  })

  it('lets the pointer pick a search row but never one against a typed address', () => {
    const hover = { type: 'POINTER_HIGHLIGHT', key: 'r2' } as const
    const picked = linkSuggestionStateReducer(browsing(null), hover)
    expect(picked.highlightKey).toBe('r2')
    expect(linkSuggestionStateReducer(picked, hover)).toBe(picked)

    const typed = type(opened(), 'example.com')
    expect(linkSuggestionStateReducer(typed, hover)).toBe(typed)

    // An opening link of a scheme that `isUrlShaped` cannot know.
    const editing = opened('geo:52.5,13.4')
    expect(linkSuggestionStateReducer(editing, hover)).toBe(editing)
  })
})

describe('linkSuggestionStateReducer — typed auto-highlight', () => {
  it('picks row 0 once the user types and rows exist or arrive later', () => {
    const searching = type(opened(), 'q3 spec')
    // Zero rows while async data loads → null; the moment rows arrive → row 0 with zero extra dispatch.
    expect(resolveHighlightIndex(searching, rows(0))).toBeNull()
    expect(resolveHighlightIndex(searching, rows(2))).toBe(0)
  })

  it.each([
    'https://example.com',
    'http://docs.plus/roadmap',
    'docs.plus/roadmap',
    'example.com',
    'mailto:hi@docs.plus',
    'localhost:3000/pad'
  ])('picks the address row for typed %p, and arrows step from it', (query) => {
    const typed = type(opened(), query)
    expect(resolveHighlightIndex(typed, rows(4))).toBe(0)

    const arrowed = linkSuggestionStateReducer(typed, { type: 'HIGHLIGHT_NEXT', keys: rows(6) })
    expect(resolveHighlightIndex(arrowed, rows(6))).toBe(1)
  })

  it('clears the pick when the query is emptied', () => {
    const cleared = type(type(opened(), 'roadmap'), '')
    expect(resolveHighlightIndex(cleared, rows(3))).toBeNull()
  })

  it('preserves user ArrowDown selection when additional async rows load', () => {
    let s = type(opened(), 'setup')
    s = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_NEXT', keys: rows(2) })
    expect(resolveHighlightIndex(s, rows(2))).toBe(1)
    expect(resolveHighlightIndex(s, rows(5))).toBe(1)
  })
})
