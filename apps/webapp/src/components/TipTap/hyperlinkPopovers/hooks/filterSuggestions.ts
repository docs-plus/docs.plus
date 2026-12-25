import { rankFuzzyItems } from '@utils/fuzzySearch'

import type { FilterArgs, FilterResult, Suggestion } from '../types'

const SCHEME_URL = /^([a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|sms:|ftp:)/i
const LOCALHOST_URL = /^localhost(?::\d+)?(?:[/?#][^\s]*)?$/i
const BARE_DOMAIN_URL =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s]*)?$/i

const SLUG_FIELD_PENALTY = 30

/** True when input looks like a typed URL (scheme, bare domain, or localhost), not a search query. */
export function isUrlShaped(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false
  return SCHEME_URL.test(trimmed) || LOCALHOST_URL.test(trimmed) || BARE_DOMAIN_URL.test(trimmed)
}

/**
 * Ranks on the title, then a document's slug. `typed` adds the title highlight and the
 * subsequence fallback. Ties keep input (TOC) order.
 */
export function rankSuggestions<T extends Suggestion>(
  items: readonly T[],
  query: string,
  typed: boolean
) {
  return rankFuzzyItems(
    items,
    query,
    (item) => [
      { text: item.title, highlight: typed },
      ...(item.kind === 'document'
        ? [{ text: item.slug, penalty: SLUG_FIELD_PENALTY, fuzzy: typed }]
        : [])
    ],
    { tieBreak: 'stable' }
  )
}

/** Filters by a typed search, attaching title `matchedRanges` (`[]` for a slug-only hit). */
export function filterSuggestions({
  query,
  headings,
  documents,
  bookmarks
}: FilterArgs): FilterResult {
  const trimmed = query.trim()
  if (!trimmed) return { headings, documents, bookmarks }

  const filter = <T extends Suggestion>(items: readonly T[]): T[] =>
    rankSuggestions(items, trimmed, true).map(({ item, ranges }) => ({
      ...item,
      matchedRanges: ranges
    }))

  return {
    headings: filter(headings),
    documents: filter(documents),
    bookmarks: filter(bookmarks)
  }
}
