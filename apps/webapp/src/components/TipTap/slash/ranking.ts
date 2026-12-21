import type { Editor, Range } from '@tiptap/core'
import { createSessionRecents } from '@utils/sessionRecents'

import {
  type ActiveBoundedMarkSummary,
  BOUNDED_INLINE_MARK_KINDS,
  type BoundedInlineMarkKind,
  isBoundedMarkKindActive
} from '../extensions/boundedInlineMarks'
import { BOUNDED_EXIT_ITEMS_BY_KIND, SLASH_ITEMS, SLASH_ITEMS_BY_ID } from './catalog'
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
 * without matching unrelated interior letters (so `red` never matches `Ordered list`).
 */
function matchesAcronym(query: string, labelWords: readonly string[]): boolean {
  if (query.length < 2 || labelWords.length < 2) return false
  let qi = 0
  for (const word of labelWords) {
    if (qi < query.length && word[0] === query[qi]) qi += 1
  }
  return qi === query.length
}

function projectGroupForContext(item: SlashCatalogItem, context: SlashContext): SlashGroup {
  if (!context.isEmptyBlock) {
    if (item.id === 'divider' || item.id === 'table') return 'media'
    if (item.id === 'sectionLink') return 'inline'
  }
  return item.group
}

function materializeItem(
  item: SlashCatalogItem,
  context: SlashContext,
  override?: { id?: string; group?: SlashGroup }
): SlashItem {
  return {
    ...item,
    id: override?.id ?? item.id,
    group: override?.group ?? projectGroupForContext(item, context)
  }
}

function browseGroupOrder(context: SlashContext): readonly SlashGroup[] {
  if (context.inTable) {
    return ['active', 'table', 'inline', 'textColor', 'highlight', 'blocks', 'media']
  }
  if (context.inHeading) {
    return ['active', 'blocks', 'textColor', 'highlight', 'media', 'inline']
  }
  if (context.inList || context.inBlockquote) {
    return ['active', 'blocks', 'inline', 'textColor', 'highlight', 'media']
  }
  if (!context.isEmptyBlock) {
    return ['active', 'recent', 'inline', 'textColor', 'highlight', 'blocks', 'media']
  }
  return ['active', 'recent', 'blocks', 'media', 'inline', 'textColor', 'highlight']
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

  if (!context.isEmptyBlock && item.group === 'inline') {
    score += 10
  }

  return score
}

function filterSlashItemsWithContext(
  editor: Editor,
  query: string,
  context: SlashContext
): SlashItem[] {
  const q = query.trim().toLowerCase()
  const qSq = squash(q)

  if (!qSq) {
    const order = browseGroupOrder(context)
    const buckets = new Map<SlashGroup, SlashItem[]>(order.map((group) => [group, []]))

    const activeBucket = buckets.get('active')
    if (activeBucket) {
      for (const kind of BOUNDED_INLINE_MARK_KINDS) {
        if (!isBoundedMarkKindActive(context.activeMarks, kind)) continue
        const exitItem = BOUNDED_EXIT_ITEMS_BY_KIND[kind]
        if (!exitItem.can(editor, context)) continue
        activeBucket.push(
          materializeItem(exitItem, context, {
            id: `active-${exitItem.id}`,
            group: 'active'
          })
        )
      }
    }

    const recentIds = recentSlashItems.list()
    if (order.includes('recent') && recentIds.length > 0) {
      const recentBucket = buckets.get('recent')!
      const suppressedIds = new Set<string>()
      for (const kind of BOUNDED_INLINE_MARK_KINDS) {
        const activeId = activeItemIdForKind(kind, context.activeMarks)
        if (activeId) suppressedIds.add(activeId)
      }
      for (const recentId of recentIds) {
        if (suppressedIds.has(recentId)) continue
        const candidate = SLASH_ITEMS_BY_ID.get(recentId)
        if (!candidate || !candidate.can(editor, context)) continue
        // Prefix with `recent-` (CSS-selector safe) to avoid duplicate React keys & DOM IDs.
        recentBucket.push(
          materializeItem(candidate, context, {
            id: `recent-${candidate.id}`,
            group: 'recent'
          })
        )
      }
    }

    for (const item of SLASH_ITEMS) {
      if (item.searchOnly) continue
      if (!item.can(editor, context)) continue
      const projected = materializeItem(item, context)
      buckets.get(projected.group!)?.push(projected)
    }

    const ordered: SlashItem[] = []
    for (const group of order) {
      const bucket = buckets.get(group)
      if (bucket) ordered.push(...bucket)
    }
    return ordered
  }

  const scored: { item: SlashItem; score: number; index: number }[] = []
  for (const entry of INDEXED_SLASH_ITEMS) {
    if (!entry.item.can(editor, context)) continue
    const score = scoreSlashItem(entry, q, qSq, context)
    if (score > 0) {
      scored.push({ item: materializeItem(entry.item, context), score, index: entry.index })
    }
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((entry) => entry.item)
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
