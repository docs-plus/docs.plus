import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import { clearFoldOverride, patchFoldOverride, setFoldOverride } from '../heading-fold'
import {
  canMapDecorations,
  filterSections,
  findAllSections,
  matchSections,
  setsDiffer,
  transactionAffectsNodeType
} from '../shared'
import type { SectionMatch } from '../shared/match-section'

export interface HeadingFilterState {
  slugs: string[]
  mode: 'or' | 'and'
  matchedSectionIds: Set<string>
  unmatchedSectionIds: ReadonlySet<string>
  totalSections: number
  decos: DecorationSet
}

export type HeadingFilterMeta =
  | { type: 'clear' }
  | {
      type: 'apply'
      slugs: string[]
      mode: 'or' | 'and'
      precomputed?: { doc: PMNode; state: HeadingFilterState }
    }

export const headingFilterPluginKey = new PluginKey<HeadingFilterState>('headingFilter')

const EMPTY_SET: ReadonlySet<string> = new Set()

function idleFilterState(doc: PMNode): HeadingFilterState {
  const sections = findAllSections(doc)
  return {
    slugs: [],
    mode: 'or',
    matchedSectionIds: new Set(sections.map((s) => s.id)),
    unmatchedSectionIds: EMPTY_SET,
    totalSections: sections.length,
    decos: DecorationSet.empty
  }
}

function buildFilterDecorations(
  doc: PMNode,
  slugs: string[],
  perQueryMatches?: Map<string, SectionMatch[]>
): DecorationSet {
  if (slugs.length === 0) return DecorationSet.empty

  const decorations: Decoration[] = []
  const seenRanges = new Set<string>()

  for (const query of slugs) {
    const sectionMatches = perQueryMatches?.get(query) ?? matchSections(doc, query)
    for (const sm of sectionMatches) {
      for (const m of sm.matches) {
        const key = `${m.from}:${m.to}`
        if (seenRanges.has(key)) continue
        seenRanges.add(key)

        decorations.push(Decoration.inline(m.from, m.to, { class: 'heading-filter-highlight' }))
      }
    }
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

function computeFilterResult(doc: PMNode, slugs: string[], mode: 'or' | 'and'): HeadingFilterState {
  if (slugs.length === 0) return idleFilterState(doc)

  const sections = findAllSections(doc)
  const totalSections = sections.length

  // One matchSections pass per slug, reused for the matched-id set + highlights.
  const perQueryMatches = new Map<string, SectionMatch[]>()
  for (const q of new Set(slugs)) perQueryMatches.set(q, matchSections(doc, q, sections))

  const { matchedIds: matchedSectionIds } = filterSections(doc, slugs, mode, {
    sections,
    perQueryMatches
  })
  const unmatchedIds = new Set<string>()
  for (const s of sections) {
    if (!matchedSectionIds.has(s.id)) unmatchedIds.add(s.id)
  }

  return {
    slugs,
    mode,
    matchedSectionIds,
    unmatchedSectionIds: unmatchedIds.size > 0 ? unmatchedIds : EMPTY_SET,
    totalSections,
    decos: buildFilterDecorations(doc, slugs, perQueryMatches)
  }
}

/** Applies filter highlights and sets the `'filter'` fold override on the same transaction. */
export function applyFilterTr(tr: Transaction, slugs: string[], mode: 'or' | 'and'): Transaction {
  if (slugs.length === 0) return clearFilterTr(tr)

  const state = computeFilterResult(tr.doc, slugs, mode)
  tr.setMeta(headingFilterPluginKey, {
    type: 'apply',
    slugs,
    mode,
    precomputed: { doc: tr.doc, state }
  } satisfies HeadingFilterMeta)
  return setFoldOverride(tr, 'filter', state.unmatchedSectionIds)
}

/** Clears filter highlights and releases the `'filter'` fold override on the same transaction. */
export function clearFilterTr(tr: Transaction): Transaction {
  tr.setMeta(headingFilterPluginKey, { type: 'clear' } satisfies HeadingFilterMeta)
  return clearFoldOverride(tr, 'filter')
}

function applyMeta(meta: HeadingFilterMeta, doc: PMNode): HeadingFilterState {
  switch (meta.type) {
    case 'clear':
      return idleFilterState(doc)

    case 'apply':
      if (meta.precomputed && meta.precomputed.doc === doc) {
        return meta.precomputed.state
      }
      return computeFilterResult(doc, meta.slugs, meta.mode)
  }
}

export function createHeadingFilterPlugin(): Plugin<HeadingFilterState> {
  return new Plugin<HeadingFilterState>({
    key: headingFilterPluginKey,

    state: {
      init(_, { doc }): HeadingFilterState {
        return idleFilterState(doc)
      },

      apply(tr, prev): HeadingFilterState {
        const meta = tr.getMeta(headingFilterPluginKey) as HeadingFilterMeta | undefined

        if (meta) {
          return applyMeta(meta, tr.doc)
        }

        if (!tr.docChanged) return prev

        const isActive = prev.slugs.length > 0

        // Mappable steps and non-heading edits never change section membership;
        // either keep prev or just remap the highlight decorations.
        if (canMapDecorations(tr, tr.before) || !transactionAffectsNodeType(tr, 'heading')) {
          if (!isActive) return prev
          // A Yjs change replaces whole blocks and drops their highlights. Rebuild only the
          // highlights: recomputing matched ids would re-fold sections mid-edit.
          let dropped = false
          const decos = prev.decos.map(tr.mapping, tr.doc, {
            onRemove: () => {
              dropped = true
            }
          })
          return { ...prev, decos: dropped ? buildFilterDecorations(tr.doc, prev.slugs) : decos }
        }

        if (!isActive) return idleFilterState(tr.doc)

        return computeFilterResult(tr.doc, prev.slugs, prev.mode)
      }
    },

    // Stateless sync: when a heading-affecting live edit changes filter matches while a filter is
    // active, patch only the diff onto `'filter'` so manually unfolded sections stay open.
    appendTransaction(transactions, oldState, newState) {
      if (!transactions.some((tr) => tr.docChanged)) return null
      if (transactions.some((tr) => tr.getMeta(headingFilterPluginKey))) return null

      const prev = headingFilterPluginKey.getState(oldState)
      const next = headingFilterPluginKey.getState(newState)
      if (!prev || !next || next.slugs.length === 0) return null
      if (!setsDiffer(prev.unmatchedSectionIds, next.unmatchedSectionIds)) return null

      const add: string[] = []
      const remove: string[] = []
      for (const id of next.unmatchedSectionIds) {
        if (!prev.unmatchedSectionIds.has(id)) add.push(id)
      }
      for (const id of prev.unmatchedSectionIds) {
        if (!next.unmatchedSectionIds.has(id)) remove.push(id)
      }

      return patchFoldOverride(newState.tr, 'filter', { add, remove })
    },

    props: {
      decorations(state) {
        return headingFilterPluginKey.getState(state)?.decos ?? DecorationSet.empty
      }
    }
  })
}
