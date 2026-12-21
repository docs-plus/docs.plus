import type { LinkSuggestionAction, LinkSuggestionState, SuggestionPanel } from '../types'
import { isUrlShaped } from './filterSuggestions'

/** Auto-highlight row 0 while actively searching with a non-URL query and >= 1 match. */
function shouldAutoHighlightFirst(
  panel: SuggestionPanel,
  query: string,
  totalRows: number
): boolean {
  return panel === 'searching' && totalRows > 0 && !isUrlShaped(query)
}

export function initialLinkSuggestionState(args: {
  defaultPanel: SuggestionPanel
}): LinkSuggestionState {
  return {
    panel: args.defaultPanel,
    query: '',
    highlightIndex: null,
    defaultPanel: args.defaultPanel
  }
}

/**
 * Synchronously resolves the effective active row index against live `totalRows`
 * so filtering, async loads, and row shrinkage never suffer a 1-frame `useEffect` lag.
 */
export function resolveHighlightIndex(
  state: LinkSuggestionState,
  totalRows: number
): number | null {
  if (totalRows <= 0) return null
  if (state.highlightIndex !== null && state.highlightIndex < totalRows) {
    return state.highlightIndex
  }
  return state.highlightIndex !== null &&
    shouldAutoHighlightFirst(state.panel, state.query, totalRows)
    ? 0
    : null
}

export function linkSuggestionStateReducer(
  state: LinkSuggestionState,
  action: LinkSuggestionAction
): LinkSuggestionState {
  switch (action.type) {
    case 'EXPAND':
      return state.panel === 'collapsed' ? { ...state, panel: 'browsing' } : state

    case 'BACK':
      // Mobile has no "above" panel; collapsing isn't meaningful.
      if (state.defaultPanel === 'browsing') return state
      return { ...state, panel: 'collapsed', highlightIndex: null }

    case 'QUERY_CHANGE': {
      // Empty query → 'browsing' (unfiltered list stays visible);
      // typing → 'searching'. Non-URL searches arm highlight preference at row 0,
      // which `resolveHighlightIndex` activates synchronously whenever `totalRows > 0`.
      const next: SuggestionPanel = action.query.trim() === '' ? 'browsing' : 'searching'
      const highlightIndex = next === 'searching' && !isUrlShaped(action.query) ? 0 : null
      if (
        action.query === state.query &&
        state.panel === next &&
        state.highlightIndex === highlightIndex
      ) {
        return state
      }
      return { ...state, query: action.query, panel: next, highlightIndex }
    }

    case 'SET_HIGHLIGHT': {
      // Direct seek used by mouse hover; clamp into [0, totalRows) or null.
      if (action.index === null) {
        return state.highlightIndex === null ? state : { ...state, highlightIndex: null }
      }
      if (action.totalRows <= 0) return state
      const clamped = Math.max(0, Math.min(action.index, action.totalRows - 1))
      return clamped === state.highlightIndex ? state : { ...state, highlightIndex: clamped }
    }

    case 'HIGHLIGHT_NEXT': {
      if (action.totalRows <= 0) return state
      const current = resolveHighlightIndex(state, action.totalRows)
      const next = current === null ? 0 : (current + 1) % action.totalRows
      return next === state.highlightIndex ? state : { ...state, highlightIndex: next }
    }

    case 'HIGHLIGHT_PREV': {
      if (action.totalRows <= 0) return state
      const current = resolveHighlightIndex(state, action.totalRows)
      const next =
        current === null
          ? action.totalRows - 1
          : (current - 1 + action.totalRows) % action.totalRows
      return next === state.highlightIndex ? state : { ...state, highlightIndex: next }
    }

    case 'HIGHLIGHT_FIRST':
      if (action.totalRows <= 0) return state
      return state.highlightIndex === 0 ? state : { ...state, highlightIndex: 0 }

    case 'HIGHLIGHT_LAST': {
      if (action.totalRows <= 0) return state
      const last = action.totalRows - 1
      return state.highlightIndex === last ? state : { ...state, highlightIndex: last }
    }
  }
}
