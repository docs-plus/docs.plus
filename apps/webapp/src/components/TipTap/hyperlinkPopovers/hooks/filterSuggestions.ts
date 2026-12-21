import { rankFuzzyItems } from '@utils/fuzzySearch'

import type { DocumentSuggestion, FilterArgs, FilterResult, MatchRange } from '../types'

const SCHEME_URL = /^(https?:\/\/|mailto:|ftp:)/i
const LOCALHOST_URL = /^localhost(?::\d+)?(?:[/?#][^\s]*)?$/i
const BARE_DOMAIN_URL =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s]*)?$/i

const STABLE_RANK_OPTIONS = { tieBreak: 'stable' } as const
const SLUG_FIELD_PENALTY = 30

/** True when input looks like a typed URL (scheme, bare domain, or localhost), not a search query. */
export function isUrlShaped(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return false
  return SCHEME_URL.test(trimmed) || LOCALHOST_URL.test(trimmed) || BARE_DOMAIN_URL.test(trimmed)
}

/**
 * URL-shaped queries pass through unfiltered; otherwise rank via `@utils/fuzzySearch`
 * (`tieBreak: 'stable'` preserves TOC/input order within equal tiers), attaching
 * primary-title `matchedRanges` (slug-only document hits carry `matchedRanges: []`).
 */
export function filterSuggestions({
  query,
  headings,
  documents,
  bookmarks
}: FilterArgs): FilterResult {
  const trimmed = query.trim()
  if (!trimmed || isUrlShaped(trimmed)) {
    return { headings, documents, bookmarks }
  }

  return {
    headings: rankByTitle(headings, trimmed),
    documents: rankDocuments(documents, trimmed),
    bookmarks: rankByTitle(bookmarks, trimmed)
  }
}

function rankByTitle<T extends { title: string; matchedRanges?: ReadonlyArray<MatchRange> }>(
  items: readonly T[],
  query: string
): T[] {
  return rankFuzzyItems(
    items,
    query,
    (item) => [{ text: item.title, penalty: 0, highlight: true, fuzzy: true }],
    STABLE_RANK_OPTIONS
  ).map(({ item, ranges }) => ({ ...item, matchedRanges: ranges }))
}

function rankDocuments(items: readonly DocumentSuggestion[], query: string): DocumentSuggestion[] {
  return rankFuzzyItems(
    items,
    query,
    (item) => [
      { text: item.title, penalty: 0, highlight: true, fuzzy: true },
      { text: item.slug, penalty: SLUG_FIELD_PENALTY, highlight: false, fuzzy: true }
    ],
    STABLE_RANK_OPTIONS
  ).map(({ item, ranges }) => ({ ...item, matchedRanges: ranges }))
}
