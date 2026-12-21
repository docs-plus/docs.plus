import type { LinkSuggestionState } from '../types'
import {
  initialLinkSuggestionState,
  linkSuggestionStateReducer,
  resolveHighlightIndex
} from './linkSuggestionStateReducer'

const desktop = (): LinkSuggestionState => initialLinkSuggestionState({ defaultPanel: 'collapsed' })
const mobile = (): LinkSuggestionState => initialLinkSuggestionState({ defaultPanel: 'browsing' })

describe('linkSuggestionStateReducer — panel transitions', () => {
  it('collapsed → browsing on EXPAND', () => {
    const out = linkSuggestionStateReducer(desktop(), { type: 'EXPAND' })
    expect(out.panel).toBe('browsing')
  })

  it('collapsed → searching when user types', () => {
    const out = linkSuggestionStateReducer(desktop(), { type: 'QUERY_CHANGE', query: 'docs' })
    expect(out.panel).toBe('searching')
    expect(out.query).toBe('docs')
  })

  it('searching → browsing when query becomes empty', () => {
    const s = linkSuggestionStateReducer(desktop(), { type: 'QUERY_CHANGE', query: 'docs' })
    const out = linkSuggestionStateReducer(s, { type: 'QUERY_CHANGE', query: '' })
    expect(out.panel).toBe('browsing')
  })

  it('browsing → collapsed on BACK (desktop)', () => {
    const s = linkSuggestionStateReducer(desktop(), { type: 'EXPAND' })
    const out = linkSuggestionStateReducer(s, { type: 'BACK' })
    expect(out.panel).toBe('collapsed')
  })

  it('BACK is a no-op on mobile (default browsing has no parent)', () => {
    const out = linkSuggestionStateReducer(mobile(), { type: 'BACK' })
    expect(out.panel).toBe('browsing')
  })
})

describe('linkSuggestionStateReducer — keyboard highlight & synchronous row resolution', () => {
  it('starts with no highlight', () => {
    expect(resolveHighlightIndex(desktop(), 3)).toBeNull()
  })

  it('HIGHLIGHT_NEXT wraps from last to first', () => {
    const s: LinkSuggestionState = { ...desktop(), panel: 'browsing', highlightIndex: 2 }
    const out = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_NEXT', totalRows: 3 })
    expect(out.highlightIndex).toBe(0)
  })

  it('HIGHLIGHT_PREV wraps from first to last', () => {
    const out = linkSuggestionStateReducer(
      { ...desktop(), panel: 'browsing', highlightIndex: 0 },
      { type: 'HIGHLIGHT_PREV', totalRows: 3 }
    )
    expect(out.highlightIndex).toBe(2)
  })

  it('HIGHLIGHT_NEXT from null sets index 0', () => {
    const out = linkSuggestionStateReducer(
      { ...desktop(), panel: 'browsing', highlightIndex: null },
      { type: 'HIGHLIGHT_NEXT', totalRows: 3 }
    )
    expect(out.highlightIndex).toBe(0)
  })

  it('resolveHighlightIndex clears browsing highlight when rows shrink out of range', () => {
    const browsing: LinkSuggestionState = { ...desktop(), panel: 'browsing', highlightIndex: 4 }
    expect(resolveHighlightIndex(browsing, 2)).toBeNull()
    expect(resolveHighlightIndex(browsing, 5)).toBe(4)
  })

  it('resolveHighlightIndex snaps searching highlight back to row 0 when rows shrink out of range', () => {
    let s = linkSuggestionStateReducer(desktop(), { type: 'QUERY_CHANGE', query: 'setup' })
    s = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_LAST', totalRows: 5 })
    expect(resolveHighlightIndex(s, 5)).toBe(4)
    expect(resolveHighlightIndex(s, 2)).toBe(0)
    // Next ArrowDown steps cleanly from snapped row 0 → row 1 with no lag frame.
    const next = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_NEXT', totalRows: 2 })
    expect(next.highlightIndex).toBe(1)
  })

  it('SET_HIGHLIGHT seeks directly to a valid row and clamps when index exceeds totalRows', () => {
    const direct = linkSuggestionStateReducer(
      { ...desktop(), panel: 'browsing', highlightIndex: 0 },
      { type: 'SET_HIGHLIGHT', index: 3, totalRows: 5 }
    )
    expect(direct.highlightIndex).toBe(3)

    const clamped = linkSuggestionStateReducer(
      { ...desktop(), panel: 'browsing', highlightIndex: null },
      { type: 'SET_HIGHLIGHT', index: 99, totalRows: 3 }
    )
    expect(clamped.highlightIndex).toBe(2)
  })

  it('SET_HIGHLIGHT { index: null } clears highlight and stays referentially equal when unchanged', () => {
    const s: LinkSuggestionState = { ...desktop(), panel: 'browsing', highlightIndex: 2 }
    const cleared = linkSuggestionStateReducer(s, {
      type: 'SET_HIGHLIGHT',
      index: null,
      totalRows: 3
    })
    expect(cleared.highlightIndex).toBeNull()
    expect(linkSuggestionStateReducer(s, { type: 'SET_HIGHLIGHT', index: 2, totalRows: 5 })).toBe(s)
  })
})

describe('linkSuggestionStateReducer — search auto-highlight', () => {
  it('auto-highlights row 0 immediately when searching non-URL queries and rows exist or arrive later', () => {
    const searching = linkSuggestionStateReducer(desktop(), {
      type: 'QUERY_CHANGE',
      query: 'q3 spec'
    })
    expect(searching.panel).toBe('searching')
    // Zero rows while async data loads → null; the moment rows arrive → row 0 with zero extra dispatch.
    expect(resolveHighlightIndex(searching, 0)).toBeNull()
    expect(resolveHighlightIndex(searching, 2)).toBe(0)
  })

  it.each([
    'https://example.com',
    'http://docs.plus/roadmap',
    'docs.plus/roadmap',
    'example.com',
    'mailto:hi@docs.plus',
    'localhost:3000/pad'
  ])('keeps highlightIndex null for URL-shaped query %p even when rows exist', (query) => {
    const typed = linkSuggestionStateReducer(desktop(), { type: 'QUERY_CHANGE', query })
    expect(resolveHighlightIndex(typed, 4)).toBeNull()
    expect(resolveHighlightIndex(typed, 6)).toBeNull()

    // Explicit keyboard selection still works if the user intentionally arrows into suggestions.
    const arrowed = linkSuggestionStateReducer(typed, { type: 'HIGHLIGHT_NEXT', totalRows: 6 })
    expect(resolveHighlightIndex(arrowed, 6)).toBe(0)
  })

  it('clears auto-highlight when a search query becomes URL-shaped or returns to browsing', () => {
    const searching = linkSuggestionStateReducer(desktop(), {
      type: 'QUERY_CHANGE',
      query: 'roadmap'
    })
    expect(resolveHighlightIndex(searching, 3)).toBe(0)

    const asUrl = linkSuggestionStateReducer(searching, {
      type: 'QUERY_CHANGE',
      query: 'roadmap.com'
    })
    expect(resolveHighlightIndex(asUrl, 3)).toBeNull()

    const cleared = linkSuggestionStateReducer(searching, { type: 'QUERY_CHANGE', query: '' })
    expect(cleared.panel).toBe('browsing')
    expect(resolveHighlightIndex(cleared, 3)).toBeNull()
  })

  it('preserves user ArrowDown selection when additional async rows load', () => {
    let s = linkSuggestionStateReducer(desktop(), {
      type: 'QUERY_CHANGE',
      query: 'setup'
    })
    s = linkSuggestionStateReducer(s, { type: 'HIGHLIGHT_NEXT', totalRows: 2 })
    expect(resolveHighlightIndex(s, 2)).toBe(1)
    expect(resolveHighlightIndex(s, 5)).toBe(1)
  })
})
