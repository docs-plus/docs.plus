import type { LinkSuggestionAction, LinkSuggestionState } from '../types'
import { isUrlShaped } from './filterSuggestions'

export function initialLinkSuggestionState(args: {
  /** The URL field's opening value; an address there beats a row under the pointer. */
  query?: string
}): LinkSuggestionState {
  return { query: args.query ?? '', typed: false, highlightKey: null }
}

/**
 * Synchronously resolves the active row index against the live item keys, so filtering,
 * async loads and row shrinkage never lag a frame or move the pick to another item.
 * Typed text picks row 0; for a typed address that row is the address itself.
 */
export function resolveHighlightIndex(
  state: LinkSuggestionState,
  keys: readonly string[]
): number | null {
  const picked = state.highlightKey === null ? -1 : keys.indexOf(state.highlightKey)
  if (picked >= 0) return picked
  return keys.length > 0 && state.typed && state.query.trim() !== '' ? 0 : null
}

const withHighlight = (state: LinkSuggestionState, highlightKey: string): LinkSuggestionState =>
  highlightKey === state.highlightKey ? state : { ...state, highlightKey }

export function linkSuggestionStateReducer(
  state: LinkSuggestionState,
  action: LinkSuggestionAction
): LinkSuggestionState {
  switch (action.type) {
    case 'QUERY_CHANGE':
      return { query: action.query, typed: true, highlightKey: null }

    case 'POINTER_HIGHLIGHT': {
      // An address, opening or typed, wins over the pointer: only a key can pick a row against it.
      const holdsAddress = isUrlShaped(state.query) || (!state.typed && state.query !== '')
      return holdsAddress ? state : withHighlight(state, action.key)
    }

    case 'HIGHLIGHT_KEY':
      return withHighlight(state, action.key)

    case 'HIGHLIGHT_NEXT':
    case 'HIGHLIGHT_PREV': {
      const total = action.keys.length
      if (total === 0) return state
      const current = resolveHighlightIndex(state, action.keys)
      const step = action.type === 'HIGHLIGHT_NEXT' ? 1 : -1
      const from = current ?? (step === 1 ? -1 : total)
      return withHighlight(state, action.keys[(from + step + total) % total])
    }

    case 'HIGHLIGHT_FIRST':
    case 'HIGHLIGHT_LAST': {
      if (action.keys.length === 0) return state
      const index = action.type === 'HIGHLIGHT_FIRST' ? 0 : action.keys.length - 1
      return withHighlight(state, action.keys[index])
    }
  }
}
