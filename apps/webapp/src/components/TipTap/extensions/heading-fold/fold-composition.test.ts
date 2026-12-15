import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { AllSelection, EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'

import {
  closeFindTr,
  createCaretFindPlugin,
  openFindTr,
  setFindQueryTr,
  stepFindTr
} from '../caret-find/caret-find-plugin'
import {
  applyFilterTr,
  clearFilterTr,
  createHeadingFilterPlugin,
  headingFilterPluginKey
} from '../heading-filter'
import {
  clearFoldOverride,
  clearTransientReveal,
  createHeadingFoldPlugin,
  foldAllSections,
  getFoldedIds,
  getFoldedIdsWithoutTransient,
  getFoldOverrideIds,
  getFoldSnapshot,
  hasFoldChange,
  hasFoldOverride,
  headingFoldPluginKey,
  isFoldTransaction,
  isHeadingFolded,
  patchFoldOverride,
  revealFoldIds,
  setFoldOverride,
  setTransientReveal,
  toggleFold,
  unfoldAllSections
} from './index'

const TocHeading = Heading.extend({
  addAttributes() {
    return { ...this.parent?.(), 'toc-id': { default: null } }
  }
})
const schema = getSchema([Document, Paragraph, Text, TocHeading])

function makeDoc() {
  return schema.nodeFromJSON({
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, 'toc-id': 'title' },
        content: [{ type: 'text', text: 'Document Title' }]
      },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'a' },
        content: [{ type: 'text', text: 'Alpha' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'alpha needle body' }] },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'b' },
        content: [{ type: 'text', text: 'Beta' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'beta needle body' }] },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'c' },
        content: [{ type: 'text', text: 'Gamma' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'gamma needle body' }] }
    ]
  })
}

function createHeadlessState(options?: {
  docId?: string
  initialFoldedIds?: string[]
  filterFirst?: boolean
}) {
  const foldPlugin = createHeadingFoldPlugin({
    documentId: options?.docId ?? 'comp-doc',
    initialFoldedIds: new Set(options?.initialFoldedIds ?? [])
  })
  const filterPlugin = createHeadingFilterPlugin()
  const findPlugin = createCaretFindPlugin()
  const plugins = options?.filterFirst
    ? [filterPlugin, foldPlugin, findPlugin]
    : [foldPlugin, filterPlugin, findPlugin]

  return EditorState.create({ doc: makeDoc(), plugins })
}

const sortedIds = (ids: ReadonlySet<string>) => [...ids].sort()

describe('heading-fold 4-layer composition', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('resolves 4-layer precedence: history-section > filter > (baseFolded \\ sessionRevealed), minus transientReveal last', () => {
    let state = createHeadlessState({ initialFoldedIds: ['a', 'b'] })

    // Layer 2: sessionRevealed subtracts from baseFolded without mutating baseFolded.
    state = state.apply(revealFoldIds(state.tr, ['a', 'nonexistent']))
    expect(sortedIds(getFoldedIds(state))).toEqual(['b'])
    expect(sortedIds(headingFoldPluginKey.getState(state)!.baseFolded)).toEqual(['a', 'b'])
    expect(sortedIds(headingFoldPluginKey.getState(state)!.sessionRevealed)).toEqual(['a'])

    // Layer 3 (lower): 'filter' override replaces baseFolded \ sessionRevealed.
    state = state.apply(applyFilterTr(state.tr, ['beta'], 'or'))
    expect(hasFoldOverride(state, 'filter')).toBe(true)
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'c'])

    // Layer 4: CaretFind transientReveal subtracts on top of active override (hit inside Gamma's folded body).
    const openTr = state.tr
    openFindTr(state, openTr)
    state = state.apply(openTr)
    const queryTr = state.tr
    setFindQueryTr(state, queryTr, 'gamma needle')
    state = state.apply(queryTr)
    expect(sortedIds(getFoldedIds(state))).toEqual(['a'])
    expect(sortedIds(getFoldedIdsWithoutTransient(state, 'caret-find'))).toEqual(['a', 'c'])

    // Layer 3 (higher): 'history-section' overrides 'filter', while 'caret-find' still subtracts 'c'.
    state = state.apply(setFoldOverride(state.tr, 'history-section', ['b', 'c']))
    expect(hasFoldOverride(state, 'history-section')).toBe(true)
    expect(sortedIds(getFoldedIds(state))).toEqual(['b'])
    expect(sortedIds(getFoldedIdsWithoutTransient(state, 'caret-find'))).toEqual(['b', 'c'])

    // Closing CaretFind restores 'history-section' override intact.
    const closeTr = state.tr
    closeFindTr(state, closeTr)
    state = state.apply(closeTr)
    expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c'])

    // Clearing 'history-section' falls back cleanly to 'filter' override.
    state = state.apply(clearFoldOverride(state.tr, 'history-section'))
    expect(hasFoldOverride(state, 'history-section')).toBe(false)
    expect(hasFoldOverride(state, 'filter')).toBe(true)
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'c'])

    // Clearing 'filter' falls back cleanly to baseFolded \ sessionRevealed.
    state = state.apply(clearFilterTr(state.tr))
    expect(hasFoldOverride(state)).toBe(false)
    expect(sortedIds(getFoldedIds(state))).toEqual(['b'])
    expect(sortedIds(headingFoldPluginKey.getState(state)!.baseFolded)).toEqual(['a', 'b'])
  })

  it('composes multiple fold operations on a single transaction without overwriting earlier ops', () => {
    let state = createHeadlessState({ initialFoldedIds: ['a'] })

    const tr1 = state.tr
    setFoldOverride(tr1, 'filter', ['a', 'b'])
    setTransientReveal(tr1, 'caret-find', ['a'])
    expect(isFoldTransaction(tr1)).toBe(true)
    state = state.apply(tr1)
    expect(sortedIds(getFoldedIds(state))).toEqual(['b'])

    const tr2 = state.tr
    setFoldOverride(tr2, 'history-section', ['a', 'b'])
    patchFoldOverride(tr2, 'history-section', { remove: ['a'], add: ['c'] })
    clearTransientReveal(tr2, 'caret-find')
    state = state.apply(tr2)
    expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c'])
    expect(sortedIds(headingFoldPluginKey.getState(state)!.baseFolded)).toEqual(['a'])
  })

  it.each([false, true])(
    'syncs HeadingFilter in one transaction and on live heading edits (filterFirst=%s)',
    (filterFirst) => {
      let state = createHeadlessState({ initialFoldedIds: ['c'], filterFirst })

      // Place caret inside Gamma's body before applying filter for 'alpha'.
      const doc = state.doc
      const gammaHeadingPos =
        doc.child(0).nodeSize +
        doc.child(1).nodeSize +
        doc.child(2).nodeSize +
        doc.child(3).nodeSize +
        doc.child(4).nodeSize
      const gammaHeadingEnd = gammaHeadingPos + doc.child(5).nodeSize - 1
      const gammaBodyPos = gammaHeadingPos + doc.child(5).nodeSize + 2
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, gammaBodyPos)))

      // Single transaction applies filter highlights + 'filter' fold override + lifts caret out of folded Gamma.
      state = state.apply(applyFilterTr(state.tr, ['alpha'], 'or'))
      expect(headingFilterPluginKey.getState(state)?.slugs).toEqual(['alpha'])
      expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c'])
      expect(state.selection.from).toBe(gammaHeadingEnd)
      expect(state.selection.to).toBe(gammaHeadingEnd)

      // Live structural heading edit: insert a new unmatched heading 'd' -> 'd' folds synchronously via appendTransaction.
      const docEnd = state.doc.content.size
      const newUnmatched = [
        schema.nodes.heading.create({ level: 2, 'toc-id': 'd' }, schema.text('Delta')),
        schema.nodes.paragraph.create(null, schema.text('delta body'))
      ]
      state = state.apply(state.tr.insert(docEnd, newUnmatched))
      expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c', 'd'])

      // Live structural heading edit: replace Beta heading node with 'Beta alpha' -> Beta unfolds synchronously.
      const betaHeadingPos =
        state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + state.doc.child(2).nodeSize
      const betaHeadingNode = state.doc.child(3)
      state = state.apply(
        state.tr.replaceWith(
          betaHeadingPos,
          betaHeadingPos + betaHeadingNode.nodeSize,
          schema.nodes.heading.create({ level: 2, 'toc-id': 'b' }, schema.text('Beta alpha'))
        )
      )
      expect(sortedIds(getFoldedIds(state))).toEqual(['c', 'd'])

      // Live structural heading edit: replace Beta heading back to 'Beta' while caret is in Beta's body ->
      // Beta re-folds synchronously and HeadingFold lifts caret to Beta's heading end.
      const betaBodyPos = betaHeadingPos + state.doc.child(3).nodeSize + 2
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, betaBodyPos)))
      state = state.apply(
        state.tr.replaceWith(
          betaHeadingPos,
          betaHeadingPos + state.doc.child(3).nodeSize,
          schema.nodes.heading.create({ level: 2, 'toc-id': 'b' }, schema.text('Beta'))
        )
      )
      expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c', 'd'])
      const betaHeadingEnd = betaHeadingPos + state.doc.child(3).nodeSize - 1
      expect(state.selection.from).toBe(betaHeadingEnd)

      // Clearing filter restores original baseFolded ('c') on the same transaction.
      state = state.apply(clearFilterTr(state.tr))
      expect(sortedIds(getFoldedIds(state))).toEqual(['c'])
      expect(hasFoldOverride(state, 'filter')).toBe(false)
    }
  )

  it('persists ONLY baseFolded mutations and keeps overrides, reveals, and Find zero-write', () => {
    const docId = 'persist-contract-doc'
    const storageKey = `editor-folds-${docId}`
    const setItemSpy = jest.spyOn(Storage.prototype, 'setItem')
    const removeItemSpy = jest.spyOn(Storage.prototype, 'removeItem')
    const origScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = jest.fn()

    const view = new EditorView(document.createElement('div'), {
      state: EditorState.create({
        doc: makeDoc(),
        plugins: [
          createHeadingFoldPlugin({ documentId: docId, initialFoldedIds: new Set(['a']) }),
          createHeadingFilterPlugin(),
          createCaretFindPlugin()
        ]
      })
    })

    try {
      setItemSpy.mockClear()
      removeItemSpy.mockClear()

      // 1. revealFoldIds never writes to localStorage.
      view.dispatch(revealFoldIds(view.state.tr, ['a']))
      expect(sortedIds(getFoldedIds(view.state))).toEqual([])
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(removeItemSpy).not.toHaveBeenCalled()

      // 2. Filter override + manual toggle/foldAll/unfoldAll under override never write to localStorage.
      view.dispatch(applyFilterTr(view.state.tr, ['alpha'], 'or'))
      expect(sortedIds(getFoldedIds(view.state))).toEqual(['b', 'c'])
      view.dispatch(toggleFold(view.state.tr, 'b', { instant: true }))
      expect(sortedIds(getFoldedIds(view.state))).toEqual(['c'])
      view.dispatch(foldAllSections(view.state.tr))
      expect(sortedIds(getFoldedIds(view.state))).toEqual(['a', 'b', 'c'])
      view.dispatch(unfoldAllSections(view.state.tr))
      expect(sortedIds(getFoldedIds(view.state))).toEqual([])
      view.dispatch(clearFilterTr(view.state.tr))
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(removeItemSpy).not.toHaveBeenCalled()
      expect(sortedIds(headingFoldPluginKey.getState(view.state)!.baseFolded)).toEqual(['a'])

      // 3. History override + patch + clear never write to localStorage.
      view.dispatch(setFoldOverride(view.state.tr, 'history-section', ['a', 'b']))
      view.dispatch(patchFoldOverride(view.state.tr, 'history-section', { remove: ['a'] }))
      view.dispatch(clearFoldOverride(view.state.tr, 'history-section'))
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(removeItemSpy).not.toHaveBeenCalled()

      // 4. CaretFind transient reveal + close never write to localStorage.
      const openTr = view.state.tr
      openFindTr(view.state, openTr)
      view.dispatch(openTr)
      const qTr = view.state.tr
      setFindQueryTr(view.state, qTr, 'alpha needle')
      view.dispatch(qTr)
      const closeTr = view.state.tr
      closeFindTr(view.state, closeTr)
      view.dispatch(closeTr)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(removeItemSpy).not.toHaveBeenCalled()

      // 5. Manual fold with no override DOES persist baseFolded (keeping session-revealed 'a' saved too!).
      view.dispatch(toggleFold(view.state.tr, 'b', { instant: true }))
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(localStorage.getItem(storageKey)!).sort()).toEqual(['a', 'b'])

      // 6. While CaretFind transiently reveals 'b', manually folding 'c' persists ['a', 'b', 'c'] without dropping 'b',
      //    and manually folding 'b' overrides CaretFind's transient reveal.
      const open2 = view.state.tr
      openFindTr(view.state, open2)
      view.dispatch(open2)
      const q2 = view.state.tr
      setFindQueryTr(view.state, q2, 'beta needle')
      view.dispatch(q2)
      expect(sortedIds(getFoldedIds(view.state))).toEqual([])

      setItemSpy.mockClear()
      view.dispatch(toggleFold(view.state.tr, 'c', { instant: true }))
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(localStorage.getItem(storageKey)!).sort()).toEqual(['a', 'b', 'c'])

      // Explicitly folding 'b' while CaretFind had revealed it immediately folds 'b'.
      view.dispatch(toggleFold(view.state.tr, 'b', { instant: true }))
      expect(sortedIds(getFoldedIds(view.state))).toEqual(['b', 'c'])

      // 7. unfoldAllSections with no override clears baseFolded and removes the localStorage key.
      view.dispatch(unfoldAllSections(view.state.tr))
      expect(removeItemSpy).toHaveBeenCalledWith(storageKey)
      expect(sortedIds(getFoldedIds(view.state))).toEqual([])
      expect(sortedIds(headingFoldPluginKey.getState(view.state)!.baseFolded)).toEqual([])
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView
      setItemSpy.mockRestore()
      removeItemSpy.mockRestore()
      view.destroy()
    }
  })

  it('preserves Cmd+A range selections on existing folds while lifting selections when folds grow', () => {
    let state = createHeadlessState({ initialFoldedIds: ['a'] })

    // Cmd+A (AllSelection) when folds didn't grow must stay intact.
    state = state.apply(state.tr.setSelection(new AllSelection(state.doc)))
    expect(state.selection.from).toBe(0)
    expect(state.selection.to).toBe(state.doc.content.size)

    // Collapsed caret moving into already-folded Alpha body must lift to Alpha's heading end.
    const alphaBodyPos = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + 2
    const alphaHeadingEnd = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize - 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, alphaBodyPos)))
    expect(state.selection.from).toBe(alphaHeadingEnd)
    expect(state.selection.to).toBe(alphaHeadingEnd)

    // Non-empty range selection inside Beta's body IS lifted when foldAllSections folds Beta.
    const betaHeadingPos =
      state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + state.doc.child(2).nodeSize
    const betaHeadingEnd = betaHeadingPos + state.doc.child(3).nodeSize - 1
    const betaBodyStart = betaHeadingPos + state.doc.child(3).nodeSize + 1
    state = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, betaBodyStart, betaBodyStart + 4))
    )
    expect(state.selection.empty).toBe(false)

    state = state.apply(foldAllSections(state.tr))
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'b', 'c'])
    expect(state.selection.empty).toBe(true)
    expect(state.selection.from).toBe(betaHeadingEnd)
  })

  it('keeps foldedIds reference-stable across non-fold edits and tracks unfolding via isHeadingFolded/hasFoldChange', () => {
    let state = createHeadlessState({ initialFoldedIds: ['a'] })
    const initialFoldedRef = getFoldedIds(state)
    const initialSnap = getFoldSnapshot(state)

    // Typing inside open Beta body preserves foldedIds reference and hasFoldChange === false.
    const betaBodyPos =
      state.doc.child(0).nodeSize +
      state.doc.child(1).nodeSize +
      state.doc.child(2).nodeSize +
      state.doc.child(3).nodeSize +
      2
    state = state.apply(state.tr.insertText(' edited', betaBodyPos))
    expect(getFoldedIds(state)).toBe(initialFoldedRef)
    expect(hasFoldChange(initialSnap, getFoldSnapshot(state))).toBe(false)

    // Animated unfold marks isHeadingFolded false immediately while foldedIds retains 'a'.
    state = state.apply(toggleFold(state.tr, 'a', { instant: false }))
    expect(getFoldedIds(state).has('a')).toBe(true)
    expect(isHeadingFolded(state, 'a')).toBe(false)
    expect(hasFoldChange(initialSnap, getFoldSnapshot(state))).toBe(true)
  })

  it('isolates two independent EditorState instances with zero shared mutable state', () => {
    let state1 = createHeadlessState({ docId: 'doc-1', initialFoldedIds: ['a'] })
    let state2 = createHeadlessState({ docId: 'doc-2', initialFoldedIds: ['c'] })

    // Filter + Find on state1 must have zero effect on state2.
    state1 = state1.apply(applyFilterTr(state1.tr, ['alpha'], 'or'))
    const open1 = state1.tr
    openFindTr(state1, open1)
    state1 = state1.apply(open1)
    const query1 = state1.tr
    setFindQueryTr(state1, query1, 'beta needle')
    state1 = state1.apply(query1)

    expect(sortedIds(getFoldedIds(state1))).toEqual(['c'])
    expect(sortedIds(getFoldedIds(state2))).toEqual(['c'])
    expect(hasFoldOverride(state1, 'filter')).toBe(true)
    expect(hasFoldOverride(state2, 'filter')).toBe(false)

    // Apply an independent filter on state2, step Find on state1, clear filter on state1.
    state2 = state2.apply(applyFilterTr(state2.tr, ['gamma'], 'or'))
    const step1 = state1.tr
    stepFindTr(state1, step1, 1)
    state1 = state1.apply(step1)
    state1 = state1.apply(clearFilterTr(state1.tr))

    expect(sortedIds(getFoldedIds(state1))).toEqual(['a'])
    expect(sortedIds(getFoldedIds(state2))).toEqual(['a', 'b'])
    expect(hasFoldOverride(state2, 'filter')).toBe(true)
  })

  it('updates HeadingFilter matchedSectionIds, totalSections, and filter fold override on top-level tr.delete(headingPos, sectionTo)', () => {
    let state = createHeadlessState()
    state = state.apply(applyFilterTr(state.tr, ['alpha'], 'or'))
    expect(headingFilterPluginKey.getState(state)?.totalSections).toBe(3)
    expect(sortedIds(headingFilterPluginKey.getState(state)!.matchedSectionIds)).toEqual(['a'])
    expect(sortedIds(getFoldOverrideIds(state, 'filter')!)).toEqual(['b', 'c'])

    // Delete section Beta (heading + body) at top level (depth 0).
    const betaHeadingPos =
      state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + state.doc.child(2).nodeSize
    const betaSectionTo = betaHeadingPos + state.doc.child(3).nodeSize + state.doc.child(4).nodeSize
    state = state.apply(state.tr.delete(betaHeadingPos, betaSectionTo))

    const filterState = headingFilterPluginKey.getState(state)!
    expect(filterState.totalSections).toBe(2)
    expect(sortedIds(filterState.matchedSectionIds)).toEqual(['a'])
    expect(sortedIds(filterState.unmatchedSectionIds)).toEqual(['c'])
    expect(sortedIds(getFoldOverrideIds(state, 'filter')!)).toEqual(['c'])
    expect(sortedIds(getFoldedIds(state))).toEqual(['c'])
  })

  it('prunes a folded heading, removes its crinkle, and unhides its body when replaced with a paragraph at top level', () => {
    const view = new EditorView(document.createElement('div'), {
      state: createHeadlessState({ initialFoldedIds: ['a'] })
    })

    try {
      expect(view.dom.querySelector('.heading-fold-crinkle[data-fold-id="a"]')).not.toBeNull()
      expect(view.dom.querySelectorAll('p.heading-fold-hidden')).toHaveLength(1)

      // Replace folded heading Alpha with a plain paragraph at top level (depth 0).
      const alphaPos = view.state.doc.child(0).nodeSize
      const alphaEnd = alphaPos + view.state.doc.child(1).nodeSize
      view.dispatch(
        view.state.tr.replaceWith(
          alphaPos,
          alphaEnd,
          schema.nodes.paragraph.create(null, schema.text('Demoted heading'))
        )
      )

      expect(sortedIds(getFoldedIds(view.state))).toEqual([])
      expect(sortedIds(headingFoldPluginKey.getState(view.state)!.baseFolded)).toEqual([])
      expect(view.dom.querySelector('.heading-fold-crinkle')).toBeNull()
      expect(view.dom.querySelectorAll('.heading-fold-hidden')).toHaveLength(0)
    } finally {
      view.destroy()
    }
  })

  it('preserves manually unfolded filter sections during live edits via patchFoldOverride and protects higher-priority animations', () => {
    let state = createHeadlessState()
    state = state.apply(applyFilterTr(state.tr, ['alpha'], 'or'))
    expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'c'])

    // User manually unfolds Gamma under active filter.
    state = state.apply(toggleFold(state.tr, 'c', { instant: true }))
    expect(sortedIds(getFoldedIds(state))).toEqual(['b'])

    // Live structural edit inserts a new unmatched heading Delta: Delta folds, Gamma stays open!
    const docEnd = state.doc.content.size
    state = state.apply(
      state.tr.insert(docEnd, [
        schema.nodes.heading.create({ level: 2, 'toc-id': 'd' }, schema.text('Delta')),
        schema.nodes.paragraph.create(null, schema.text('delta body'))
      ])
    )
    expect(sortedIds(getFoldedIds(state))).toEqual(['b', 'd'])

    // Shadowed 'filter' patchOverride must not cancel an active animation on higher-priority 'history-section'.
    state = state.apply(setFoldOverride(state.tr, 'history-section', ['a']))
    state = state.apply(toggleFold(state.tr, 'a', { instant: false }))
    expect(headingFoldPluginKey.getState(state)!.animating.get('a')).toBe('unfolding')

    state = state.apply(patchFoldOverride(state.tr, 'filter', { add: ['a'] }))
    expect(headingFoldPluginKey.getState(state)!.animating.get('a')).toBe('unfolding')
  })

  it('applies full-read empty override above filter and baseFolded without mutating baseFolded and restores prior folds on clear', () => {
    let state = createHeadlessState({ initialFoldedIds: ['a', 'b'] })

    // Active filter folds 'a' and 'c'.
    state = state.apply(applyFilterTr(state.tr, ['beta'], 'or'))
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'c'])

    // Entering full-read installs an empty override that unfolds every section without touching baseFolded.
    state = state.apply(setFoldOverride(state.tr, 'full-read', []))
    expect(hasFoldOverride(state, 'full-read')).toBe(true)
    expect(sortedIds(getFoldedIds(state))).toEqual([])
    expect(sortedIds(headingFoldPluginKey.getState(state)!.baseFolded)).toEqual(['a', 'b'])

    // Clearing full-read restores the active filter override cleanly.
    state = state.apply(clearFoldOverride(state.tr, 'full-read'))
    expect(hasFoldOverride(state, 'full-read')).toBe(false)
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'c'])

    // Clearing filter restores persisted baseFolded intact.
    state = state.apply(clearFilterTr(state.tr))
    expect(sortedIds(getFoldedIds(state))).toEqual(['a', 'b'])
  })
})
