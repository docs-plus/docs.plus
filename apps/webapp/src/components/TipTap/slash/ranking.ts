import type { Editor, Range } from '@tiptap/core'
import type { MatchRange } from '@utils/fuzzySearch'
import { createSessionRecents } from '@utils/sessionRecents'

import {
  type ActiveBoundedMarkSummary,
  BOUNDED_INLINE_MARK_KINDS,
  type BoundedInlineMarkKind,
  isBoundedMarkKindActive
} from '../extensions/boundedInlineMarks'
import {
  BOUNDED_EXIT_ITEMS_BY_KIND,
  HIGHLIGHT_ITEMS,
  isSlashItemAvailable,
  SLASH_ITEMS,
  SLASH_ITEMS_BY_ID,
  TABLE_ACTION_IDS,
  TEXT_COLOR_ITEMS
} from './catalog'
import { readSlashContext, resolveSlashRangeFromQuery } from './context'
import type {
  SlashCatalogItem,
  SlashContext,
  SlashGroup,
  SlashItem,
  SlashQueryResult
} from './types'

const MAX_RECENT_SLASH_ITEMS = 3
const HIGHLIGHT_GENERIC_QUERIES = new Set(['highlight', 'hl', 'bg', 'background', 'mark'])

const squash = (value: string): string => value.toLowerCase().replace(/\s+/g, '')

type IndexedSlashCatalogItem = {
  item: SlashCatalogItem
  index: number
  labelL: string
  labelSq: string
  labelWords: readonly string[]
  aliasesSq: readonly string[]
  keywordsSq: readonly string[]
}

// Pre-index catalog search tokens once at module init (zero per-keystroke allocations).
const INDEXED_SLASH_ITEMS: readonly IndexedSlashCatalogItem[] = SLASH_ITEMS.map((item, index) => {
  const labelL = item.label.toLowerCase()
  return {
    item,
    index,
    labelL,
    labelSq: squash(item.label),
    labelWords: labelL.split(/[\s-]+/).filter(Boolean),
    aliasesSq: item.aliases.map(squash),
    keywordsSq: (item.keywords ?? []).map(squash)
  }
})

/** Session-scoped recent command memory (in-memory only; zero localStorage writes). */
export const recentSlashItems = createSessionRecents(MAX_RECENT_SLASH_ITEMS)

export function recordRecentSlashItem(id: string): void {
  if (id.startsWith('active-')) return
  const canonicalId = id.startsWith('recent-') ? id.slice('recent-'.length) : id
  const item = SLASH_ITEMS_BY_ID.get(canonicalId)
  if (!item || item.exitKind) return
  recentSlashItems.record(canonicalId)
}

export function resetRecentSlashItems(): void {
  recentSlashItems.reset()
}

function activeItemIdForKind(
  kind: BoundedInlineMarkKind,
  activeMarks: ActiveBoundedMarkSummary
): string | null {
  switch (kind) {
    case 'highlight':
      return activeMarks.highlight ? `highlight-${activeMarks.highlight}` : null
    case 'textColor':
      return activeMarks.textColor ? `textColor-${activeMarks.textColor}` : null
    case 'inlineCode':
      return activeMarks.inlineCode ? 'inlineCode' : null
    case 'superscript':
      return activeMarks.superscript ? 'superscript' : null
    case 'subscript':
      return activeMarks.subscript ? 'subscript' : null
  }
}

/**
 * Matches word-initial acronyms (e.g. `cb` -> `Code block`, `cf` -> `Clear formatting`)
 * without matching unrelated interior letters (so `red` never matches `Numbered list`).
 */
function matchesAcronym(query: string, labelWords: readonly string[]): boolean {
  if (query.length < 2 || labelWords.length < 2) return false
  let qi = 0
  for (const word of labelWords) {
    if (qi < query.length && word[0] === query[qi]) qi += 1
  }
  return qi === query.length
}

type BrowseSection = readonly [SlashGroup, readonly string[]]

const AT_CURSOR = ['sectionLink', 'comment', 'today', 'textColorMenu', 'highlightMenu']
const INSERT = ['picture', 'table', 'divider', 'diagram', 'codeBlock']
// `can` hides the current style and the blocked rows, so each list names every candidate.
const LINE_STYLES = ['normal', 'bulletList', 'orderedList', 'taskList', 'blockquote']
const HEADING_STYLES = ['normal', 'subtitle', 'heading1', 'heading2', 'heading3']
const BLOCKS = [
  'normal',
  'heading1',
  'heading2',
  'heading3',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'subtitle'
]

/** The empty-query order for the place that holds the caret. */
function browseSections(context: SlashContext): readonly BrowseSection[] {
  const atCursor: BrowseSection = ['atCursor', AT_CURSOR]
  const insert: BrowseSection = ['insert', INSERT]
  const lineStyles: BrowseSection = ['turnInto', LINE_STYLES]

  if (context.inTable) return [['table', TABLE_ACTION_IDS], atCursor, lineStyles, insert]
  if (context.inHeading) return [['turnInto', HEADING_STYLES], atCursor, insert]
  if (context.inList || context.inBlockquote) return [lineStyles, atCursor, insert]
  if (!context.isEmptyBlock) return [atCursor, insert, ['turnInto', BLOCKS]]
  return [['blocks', BLOCKS], insert, atCursor]
}

function materializeItem(
  editor: Editor,
  item: SlashCatalogItem,
  context: SlashContext,
  override?: Partial<Pick<SlashItem, 'id' | 'group' | 'matchRanges' | 'disabledReason'>>
): SlashItem {
  const swatches = item.opensSwatches
    ? (item.opensSwatches === 'text' ? TEXT_COLOR_ITEMS : HIGHLIGHT_ITEMS).filter((swatch) =>
        swatch.can(editor, context)
      )
    : undefined
  return { ...item, ...(swatches && { swatches }), ...override }
}

/** Bold letters for a typed query: a word start first, then anywhere, then word initials. */
function labelMatchRanges(label: string, qSq: string): MatchRange[] {
  const lower = label.toLowerCase()
  const positions = [...lower].flatMap((char, i) => (char === ' ' ? [] : [i]))
  const squashed = squash(lower)
  const startsWord = (pos: number) => pos === 0 || /[\s-]/.test(lower[pos - 1]!)
  let at = positions.findIndex((pos, i) => startsWord(pos) && squashed.startsWith(qSq, i))
  if (at < 0) at = squashed.indexOf(qSq)
  if (at >= 0) return positions.slice(at, at + qSq.length).map((pos) => [pos, pos + 1])
  if (!matchesAcronym(qSq, lower.split(/[\s-]+/))) return []
  return positions
    .filter(startsWord)
    .slice(0, qSq.length)
    .map((pos) => [pos, pos + 1])
}

function scoreSlashItem(
  entry: IndexedSlashCatalogItem,
  q: string,
  qSq: string,
  context: SlashContext
): number {
  const { item, labelL, labelSq, labelWords, aliasesSq, keywordsSq } = entry
  let score = 0

  if (labelL === q || labelSq === qSq || aliasesSq.includes(qSq)) {
    score = 500
  } else if (
    labelL.startsWith(q) ||
    labelSq.startsWith(qSq) ||
    aliasesSq.some((alias) => alias.startsWith(qSq))
  ) {
    score = 400
  } else if (
    labelWords.some((word) => word.startsWith(qSq)) ||
    keywordsSq.some((kw) => kw.startsWith(qSq))
  ) {
    score = 300
  } else if (qSq.length >= 4 && (labelL.includes(q) || labelSq.includes(qSq))) {
    score = 200
  } else if (matchesAcronym(qSq, labelWords)) {
    score = 100
  }

  if (score === 0) return 0

  if (context.inTable && item.group === 'table') score += 45

  if (qSq === 'sub') {
    if (context.isEmptyBlock && item.id === 'subtitle') score += 30
    if (!context.isEmptyBlock && item.id === 'subscript') score += 30
  }

  if (qSq === 'code') {
    if (context.isEmptyBlock && item.id === 'codeBlock') score += 30
    if (!context.isEmptyBlock && item.id === 'inlineCode') score += 30
  }

  if (HIGHLIGHT_GENERIC_QUERIES.has(qSq) && item.id === 'highlight-yellow') {
    score += 35
  }

  if (item.exitKind && isBoundedMarkKindActive(context.activeMarks, item.exitKind)) {
    score += item.exitKind === 'textColor' ? 60 : 65
  }

  if (!context.isEmptyBlock && item.group === 'atCursor') {
    score += 10
  }

  return score
}

function browseSlashItems(editor: Editor, context: SlashContext): SlashItem[] {
  const items: SlashItem[] = []
  const suppressedIds = new Set<string>()

  for (const kind of BOUNDED_INLINE_MARK_KINDS) {
    const activeId = activeItemIdForKind(kind, context.activeMarks)
    if (activeId) suppressedIds.add(activeId)
    if (!isBoundedMarkKindActive(context.activeMarks, kind)) continue
    const exitItem = BOUNDED_EXIT_ITEMS_BY_KIND[kind]
    if (!isSlashItemAvailable(exitItem, editor, context)) continue
    items.push(
      materializeItem(editor, exitItem, context, { id: `active-${exitItem.id}`, group: 'active' })
    )
  }

  const recentIds = new Set<string>()
  if (context.blockKind === 'paragraph') {
    for (const id of recentSlashItems.list()) {
      if (suppressedIds.has(id)) continue
      const item = SLASH_ITEMS_BY_ID.get(id)
      if (!item || item.searchOnly || !isSlashItemAvailable(item, editor, context)) continue
      recentIds.add(id)
      // Prefix with `recent-` (CSS-selector safe) to avoid duplicate React keys & DOM IDs.
      items.push(materializeItem(editor, item, context, { id: `recent-${id}`, group: 'recent' }))
    }
  }

  for (const [group, ids] of browseSections(context)) {
    for (const id of ids) {
      const item = SLASH_ITEMS_BY_ID.get(id)
      if (!item || recentIds.has(id) || !isSlashItemAvailable(item, editor, context)) continue
      items.push(materializeItem(editor, item, context, { group }))
    }
  }

  return items
}

function filterSlashItemsWithContext(
  editor: Editor,
  query: string,
  context: SlashContext
): SlashItem[] {
  const q = query.trim().toLowerCase()
  const qSq = squash(q)
  if (!qSq) return browseSlashItems(editor, context)

  const recentIds = recentSlashItems.list()
  const recentRank = (id: string) => {
    const rank = recentIds.indexOf(id)
    return rank < 0 ? recentIds.length : rank
  }
  const matches = INDEXED_SLASH_ITEMS.map((entry) => ({
    item: entry.item,
    index: entry.index,
    score: scoreSlashItem(entry, q, qSq, context)
  }))
    .filter((match) => match.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || recentRank(a.item.id) - recentRank(b.item.id) || a.index - b.index
    )
  const toRow = (item: SlashCatalogItem, disabledReason?: string) =>
    materializeItem(editor, item, context, {
      matchRanges: labelMatchRanges(item.label, qSq),
      ...(disabledReason && { disabledReason })
    })

  const available = matches.filter((match) => isSlashItemAvailable(match.item, editor, context))
  if (available.length > 0) return available.map((match) => toRow(match.item))

  // Only blocked rows match: show why, instead of an empty list.
  return matches.flatMap((match) => {
    const reason = match.item.blockedReason?.(context)
    return reason ? [toRow(match.item, reason)] : []
  })
}

/**
 * Evaluates a Slash menu query in one pass: reads `SlashContext` once and returns both
 * the filtered/ranked items and that snapshot.
 */
export function evaluateSlashQuery(editor: Editor, query: string, range?: Range): SlashQueryResult {
  const effectiveRange = range ?? resolveSlashRangeFromQuery(editor.state, query)
  const context = readSlashContext(editor, effectiveRange)
  return {
    context,
    items: filterSlashItemsWithContext(editor, query, context)
  }
}

export function filterSlashItems(editor: Editor, query: string, range?: Range): SlashItem[] {
  return evaluateSlashQuery(editor, query, range).items
}
