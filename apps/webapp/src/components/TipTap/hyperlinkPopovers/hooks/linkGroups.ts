import { normalizeHref, toStoredLink } from '@docs.plus/extension-hyperlink'

import type { LinkGroup, LinkGroupsArgs, LinkRow, Suggestion } from '../types'
import { filterSuggestions, isUrlShaped, rankSuggestions } from './filterSuggestions'

const BROWSE_LIMIT = { headings: 5, documents: 5, bookmarks: 3 }
const WORD_MATCH_LIMIT = 3

export const rowKey = (row: LinkRow): string => `${row.kind}:${row.id}`

/** The words an address names: its last path part, or else the site name. */
export function addressWords(address: string): string {
  const [host, ...path] = address
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:(\/\/)?/i, '')
    .split(/[?#]/)[0]
    .split('/')
  const source = path.filter(Boolean).pop() ?? host.replace(/^www\./i, '').split('.')[0]
  const words = source.replace(/[-_+.]+/g, ' ').trim()
  return words.length < 3 ? '' : words
}

// No subsequence fallback: a suggestion nobody typed for must share real words.
function matchWords(words: string, items: readonly Suggestion[]): Suggestion[] {
  if (words.length < 2) return []
  return rankSuggestions(items, words, false).map(({ item }) => item)
}

const group = (label: string, rows: LinkRow[]): LinkGroup[] =>
  rows.length > 0 ? [{ label, rows }] : []

const rankedGroups = ({ headings, documents, bookmarks }: Omit<LinkGroupsArgs, 'query'>) => [
  ...group('Headings', headings),
  ...group('Documents', documents),
  ...group('Bookmarks', bookmarks)
]

export function buildLinkGroups(args: LinkGroupsArgs): LinkGroup[] {
  const { query, words, showAll, headings, documents, bookmarks, searchedDocuments = [] } = args
  const known = new Set(documents.map((doc) => doc.id))
  const allDocuments = [...documents, ...searchedDocuments.filter((doc) => !known.has(doc.id))]
  const all = [...headings, ...allDocuments, ...bookmarks]

  if (isUrlShaped(query)) {
    const link = toStoredLink(query)
    // No rows for an address Apply refuses: Enter takes row 0, so a match would replace it.
    if (!link) return []
    const title = `Link to ${normalizeHref(link)}`
    return [
      { label: null, rows: [{ kind: 'address', id: 'address', title }] },
      ...group('Matches', matchWords(addressWords(query), all))
    ]
  }

  if (query.trim()) {
    const ranked = filterSuggestions({ query, headings, documents: allDocuments, bookmarks })
    return rankedGroups({ ...args, ...ranked })
  }

  const matches = matchWords(words, all).slice(0, WORD_MATCH_LIMIT)
  const taken = new Set(matches.map(rowKey))
  let truncated = false
  const browse = <T extends Suggestion>(items: T[], limit: number): T[] => {
    const rest = items.filter((item) => !taken.has(rowKey(item)))
    if (showAll || rest.length <= limit) return rest
    truncated = true
    return rest.slice(0, limit)
  }

  const groups = [
    ...group('Matches your words', matches),
    ...rankedGroups({
      ...args,
      headings: browse(headings, BROWSE_LIMIT.headings),
      documents: browse(documents, BROWSE_LIMIT.documents),
      bookmarks: browse(bookmarks, BROWSE_LIMIT.bookmarks)
    })
  ]
  if (truncated)
    groups.push({ label: null, rows: [{ kind: 'more', id: 'more', title: 'Show all' }] })
  return groups
}
