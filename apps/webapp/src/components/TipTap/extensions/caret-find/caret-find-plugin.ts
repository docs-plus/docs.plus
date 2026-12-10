import type { Node as PMNode } from '@tiptap/pm/model'
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction
} from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { scrollElementInMobilePadEditor } from '@utils/scrollMobilePadEditor'

import {
  clearTransientReveal,
  foldedSectionsAt,
  getFoldedIdsWithoutTransient,
  headingFoldPluginKey,
  isFoldCaretLiftTransaction,
  setTransientReveal
} from '../heading-fold'
import { setsDiffer } from '../shared'

export const CARET_FIND_HIT_CAP = 9999
// Paint only a window around the current hit, so a huge count stays cheap to draw.
const CARET_FIND_PAINT_CAP = 200
const PREFILL_MAX_CHARS = 100
const EMPTY_SET: ReadonlySet<string> = new Set()

interface FindHit {
  from: number
  to: number
}

interface CaretFindState {
  open: boolean
  query: string
  hits: FindHit[]
  capped: boolean
  current: number
  /**
   * Bumped when Find picks a hit (open, query, step), so the view scrolls only then,
   * never on a remote edit.
   */
  revealSeq: number
  decos: DecorationSet
}

type CaretFindPatch = Partial<
  Pick<CaretFindState, 'query' | 'hits' | 'capped' | 'current' | 'revealSeq'>
>

type CaretFindMeta =
  | { type: 'open'; patch: CaretFindPatch }
  | { type: 'close' }
  | { type: 'update'; patch: CaretFindPatch }

export const caretFindPluginKey = new PluginKey<CaretFindState>('caretFind')

// Leaf inline nodes (images, breaks) stand in as one char each so no hit spans them.
const OBJECT_CHAR = '\uFFFC'

// Per code point, and only when the length holds, so a string index stays a doc offset.
function foldCase(text: string): string {
  let out = ''
  for (const ch of text) {
    const lower = ch.toLowerCase()
    out += lower.length === ch.length ? lower : ch
  }
  return out
}

/** Literal, case-insensitive hits in every textblock, Title included, in doc order. */
function findHits(
  doc: PMNode,
  query: string,
  cap = CARET_FIND_HIT_CAP
): { hits: FindHit[]; capped: boolean } {
  const needle = foldCase(query)
  const hits: FindHit[] = []
  let capped = false
  if (!needle) return { hits, capped }

  doc.descendants((node, pos) => {
    if (capped) return false
    if (!node.isTextblock) return true

    let text = ''
    node.forEach((child) => {
      text += child.isText ? (child.text ?? '') : OBJECT_CHAR.repeat(child.nodeSize)
    })
    const haystack = foldCase(text)
    const start = pos + 1

    let at = haystack.indexOf(needle)
    while (at !== -1) {
      if (hits.length === cap) {
        capped = true
        break
      }
      hits.push({ from: start + at, to: start + at + needle.length })
      at = haystack.indexOf(needle, at + needle.length)
    }
    return false
  })

  return { hits, capped }
}

function buildDecorations(doc: PMNode, hits: FindHit[], current: number): DecorationSet {
  if (hits.length === 0) return DecorationSet.empty
  const half = CARET_FIND_PAINT_CAP / 2
  const start = Math.max(0, Math.min(current - half, hits.length - CARET_FIND_PAINT_CAP))
  return DecorationSet.create(
    doc,
    hits.slice(start, start + CARET_FIND_PAINT_CAP).map((hit, i) =>
      Decoration.inline(hit.from, hit.to, {
        class: start + i === current ? 'caret-find-hit caret-find-current' : 'caret-find-hit'
      })
    )
  )
}

// The hit that holds the caret or follows it, so a step from inside hit k lands on k + 1.
function hitAtCaret(hits: FindHit[], pos: number): number {
  if (hits.length === 0) return -1
  const index = hits.findIndex((hit) => hit.to > pos)
  return index === -1 ? 0 : index
}

function neededTransientReveal(
  state: EditorState,
  doc: PMNode,
  hits: FindHit[],
  index: number
): Set<string> {
  const hit = hits[index]
  if (!hit) return new Set()
  const baselineFolded = getFoldedIdsWithoutTransient(state, 'caret-find')
  return new Set(foldedSectionsAt(doc, hit.from, baselineFolded).map((s) => s.id))
}

function applyTransientReveal(tr: Transaction, needed: ReadonlySet<string>): Transaction {
  return needed.size > 0
    ? setTransientReveal(tr, 'caret-find', needed)
    : clearTransientReveal(tr, 'caret-find')
}

/**
 * Reveals only the folded sections that hide hit `index` via a transient reveal.
 * Sections Find opened for the previous hit fold back automatically; persisted folds stay intact.
 */
function revealHit(
  state: EditorState,
  tr: Transaction,
  find: Pick<CaretFindState, 'revealSeq'>,
  hits: FindHit[],
  index: number
): CaretFindPatch {
  applyTransientReveal(tr, neededTransientReveal(state, tr.doc, hits, index))
  return { current: index, revealSeq: find.revealSeq + 1 }
}

/** A short selection inside one textblock, as find text; null otherwise. */
function selectionQuery(state: EditorState): string | null {
  const { selection } = state
  if (!(selection instanceof TextSelection) || selection.empty) return null
  const { $from, $to, from, to } = selection
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null
  if (to - from > PREFILL_MAX_CHARS) return null
  return state.doc.textBetween(from, to, '', OBJECT_CHAR)
}

export function openFindTr(state: EditorState, tr: Transaction): void {
  const find = caretFindPluginKey.getState(state)
  if (!find) return
  let patch: CaretFindPatch = {}
  if (!find.open) {
    // The same text in another case keeps the typed query, so a reopen keeps its casing.
    const selected = selectionQuery(state)
    const query = selected && foldCase(selected) !== foldCase(find.query) ? selected : find.query
    if (query) {
      const { hits, capped } = findHits(tr.doc, query)
      const index = hitAtCaret(hits, state.selection.from)
      patch = { query, hits, capped, ...revealHit(state, tr, find, hits, index) }
    }
  }
  tr.setMeta(caretFindPluginKey, { type: 'open', patch } satisfies CaretFindMeta)
}

export function setFindQueryTr(state: EditorState, tr: Transaction, query: string): void {
  const find = caretFindPluginKey.getState(state)
  // A late debounced query must not paint or unfold behind a closed bar.
  if (!find?.open) return
  const { hits, capped } = findHits(tr.doc, query)
  const index = hitAtCaret(hits, state.selection.from)
  const patch = { query, hits, capped, ...revealHit(state, tr, find, hits, index) }
  tr.setMeta(caretFindPluginKey, { type: 'update', patch } satisfies CaretFindMeta)
}

export function stepFindTr(state: EditorState, tr: Transaction, direction: 1 | -1): boolean {
  const find = caretFindPluginKey.getState(state)
  if (!find?.open || find.hits.length === 0) return false
  const count = find.hits.length
  const index = (find.current + direction + count) % count
  const patch = revealHit(state, tr, find, find.hits, index)
  tr.setSelection(TextSelection.create(tr.doc, find.hits[index].from))
  tr.setMeta(caretFindPluginKey, { type: 'update', patch } satisfies CaretFindMeta)
  return true
}

/**
 * Selects the current hit and clears Find's transient reveals so sections Find opened fold back.
 * HeadingFold's caret lift moves any selection inside a re-folded body onto its visible heading.
 */
export function closeFindTr(state: EditorState, tr: Transaction): void {
  const find = caretFindPluginKey.getState(state)
  if (!find) return
  const hit = find.hits[find.current]
  if (hit) tr.setSelection(TextSelection.create(tr.doc, hit.from, hit.to))

  clearTransientReveal(tr, 'caret-find')
  tr.setMeta(caretFindPluginKey, { type: 'close' } satisfies CaretFindMeta)
}

function closedState(query: string, revealSeq: number): CaretFindState {
  return {
    open: false,
    query,
    hits: [],
    capped: false,
    current: -1,
    revealSeq,
    decos: DecorationSet.empty
  }
}

function withPatch(prev: CaretFindState, patch: CaretFindPatch, doc: PMNode): CaretFindState {
  const next = { ...prev, ...patch }
  return { ...next, decos: buildDecorations(doc, next.hits, next.current) }
}

export function createCaretFindPlugin(): Plugin<CaretFindState> {
  return new Plugin<CaretFindState>({
    key: caretFindPluginKey,

    state: {
      init: () => closedState('', 0),

      apply(tr, prev): CaretFindState {
        const meta = tr.getMeta(caretFindPluginKey) as CaretFindMeta | undefined

        if (meta?.type === 'close') return closedState(prev.query, prev.revealSeq)
        if (meta?.type === 'open') return withPatch({ ...prev, open: true }, meta.patch, tr.doc)
        if (meta?.type === 'update') return withPatch(prev, meta.patch, tr.doc)
        if (!prev.open || !prev.query) return prev

        // The current hit is the one at the caret. Typing leaves the caret alone, a step puts
        // it on the hit, and a caret move picks a new one. A y-sync change replaces the whole
        // doc, so mapping the old hit loses it, but the restored caret keeps the index.
        if (!tr.docChanged) {
          if (!tr.selectionSet || isFoldCaretLiftTransaction(tr)) return prev
          const current = hitAtCaret(prev.hits, tr.selection.from)
          return current === prev.current ? prev : withPatch(prev, { current }, tr.doc)
        }

        // A full rescan per doc change, only while Find is open; hits cap at 9,999.
        const { hits, capped } = findHits(tr.doc, prev.query)
        const current = hitAtCaret(hits, tr.selection.from)
        return withPatch(prev, { hits, capped, current }, tr.doc)
      }
    },

    // Stateless sync: when a caret click or doc edit changes the active Find hit outside
    // CaretFind's own meta transactions, update or clear `'caret-find'` transientReveal.
    appendTransaction(transactions, oldState, newState) {
      if (transactions.some((tr) => tr.getMeta(caretFindPluginKey))) return null
      if (transactions.some((tr) => isFoldCaretLiftTransaction(tr))) return null

      const prev = caretFindPluginKey.getState(oldState)
      const next = caretFindPluginKey.getState(newState)
      if (!prev || !next || !next.open) return null

      const docChanged = transactions.some((tr) => tr.docChanged)
      if (!docChanged && prev.current === next.current) return null

      const nextNeeded = neededTransientReveal(newState, newState.doc, next.hits, next.current)
      if (prev.current === next.current) {
        const prevNeeded = neededTransientReveal(oldState, oldState.doc, prev.hits, prev.current)
        if (!setsDiffer(prevNeeded, nextNeeded)) return null
      }

      const currentTransient =
        headingFoldPluginKey.getState(newState)?.transientReveal.get('caret-find') ?? EMPTY_SET
      if (!setsDiffer(currentTransient, nextNeeded)) return null

      return applyTransientReveal(newState.tr, nextNeeded)
    },

    props: {
      decorations(state) {
        return caretFindPluginKey.getState(state)?.decos ?? DecorationSet.empty
      }
    },

    view() {
      return {
        update(view, prevState) {
          const find = caretFindPluginKey.getState(view.state)
          if (!find || find.revealSeq === caretFindPluginKey.getState(prevState)?.revealSeq) return
          // The find input holds focus, so ProseMirror's own scrollIntoView does nothing.
          const hit = view.dom.querySelector('.caret-find-current')
          // Instant beats the wrapper's scroll-smooth, so a held Enter and reduced motion jump.
          if (!hit || scrollElementInMobilePadEditor(hit, { behavior: 'instant' })) return
          hit.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        }
      }
    }
  })
}
