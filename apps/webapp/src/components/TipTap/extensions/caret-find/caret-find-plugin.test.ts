import { Schema, Slice } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'

import { createHeadingFoldPlugin, getFoldedIds, headingFoldPluginKey } from '../heading-fold'
import {
  caretFindPluginKey,
  closeFindTr,
  createCaretFindPlugin,
  openFindTr,
  setFindQueryTr,
  stepFindTr
} from './caret-find-plugin'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
    heading: {
      group: 'block',
      content: 'text*',
      attrs: { level: { default: 2 }, 'toc-id': { default: null } },
      toDOM: (node) => [`h${node.attrs.level}`, { 'data-toc-id': node.attrs['toc-id'] }, 0]
    },
    text: { group: 'inline' }
  }
})

describe('caret find plugin', () => {
  it('keeps the current index through a whole-document replace', () => {
    const lines = Array.from({ length: 12 }, (_, i) =>
      schema.node('paragraph', null, schema.text(`line ${i} apple`))
    )
    let state = EditorState.create({
      doc: schema.node('doc', null, lines),
      plugins: [createCaretFindPlugin()]
    })
    const run = (fn: (state: EditorState, tr: Transaction) => unknown) => {
      const tr = state.tr
      fn(state, tr)
      state = state.apply(tr)
    }

    run(openFindTr)
    run((s, tr) => setFindQueryTr(s, tr, 'apple'))
    for (let i = 0; i < 6; i++) run((s, tr) => stepFindTr(s, tr, 1))
    expect(caretFindPluginKey.getState(state)?.current).toBe(6)

    // y-tiptap's fallback path replaces the whole document on a remote change, then restores the caret.
    const { from } = state.selection
    const tr = state.tr.replace(0, state.doc.content.size, new Slice(state.doc.content, 0, 0))
    tr.setSelection(TextSelection.create(tr.doc, from))
    state = state.apply(tr)

    const find = caretFindPluginKey.getState(state)
    expect(find?.hits).toHaveLength(12)
    expect(find?.current).toBe(6)
  })

  it('transiently reveals folded hits, re-folds on step/close, and lifts range selections via HeadingFold', () => {
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 2, 'toc-id': 'sec-a' }, schema.text('Section A')),
      schema.node('paragraph', null, schema.text('hidden needle one')),
      schema.node('heading', { level: 2, 'toc-id': 'sec-b' }, schema.text('Section B')),
      schema.node('paragraph', null, schema.text('hidden needle two')),
      schema.node('heading', { level: 2, 'toc-id': 'sec-c' }, schema.text('Section C')),
      schema.node('paragraph', null, schema.text('open needle three'))
    ])

    let state = EditorState.create({
      doc,
      plugins: [
        createHeadingFoldPlugin({
          documentId: 'caret-find-transient',
          initialFoldedIds: new Set(['sec-a', 'sec-b'])
        }),
        createCaretFindPlugin()
      ]
    })
    const run = (fn: (state: EditorState, tr: Transaction) => unknown) => {
      const tr = state.tr
      fn(state, tr)
      state = state.apply(tr)
    }

    run(openFindTr)
    run((s, tr) => setFindQueryTr(s, tr, 'needle'))
    expect([...getFoldedIds(state)]).toEqual(['sec-b'])
    expect([...headingFoldPluginKey.getState(state)!.baseFolded].sort()).toEqual(['sec-a', 'sec-b'])

    // Stepping to hit 2 in sec-b re-folds sec-a and reveals sec-b.
    run((s, tr) => stepFindTr(s, tr, 1))
    expect([...getFoldedIds(state)]).toEqual(['sec-a'])

    // Closing on hit 2 re-folds sec-b and lifts [hit.from, hit.to] onto sec-b's heading end.
    const secBHeadingEnd = doc.child(0).nodeSize + doc.child(1).nodeSize + doc.child(2).nodeSize - 1
    run(closeFindTr)
    expect([...getFoldedIds(state)].sort()).toEqual(['sec-a', 'sec-b'])
    expect(state.selection.empty).toBe(true)
    expect(state.selection.from).toBe(secBHeadingEnd)

    // Reopen, step to hit 3 in open sec-c, and close: range selection on the visible hit is preserved.
    run(openFindTr)
    run((s, tr) => stepFindTr(s, tr, 1))
    expect(caretFindPluginKey.getState(state)?.current).toBe(2)
    expect([...getFoldedIds(state)].sort()).toEqual(['sec-a', 'sec-b'])
    const hit3 = caretFindPluginKey.getState(state)!.hits[2]
    run(closeFindTr)
    expect(state.selection.from).toBe(hit3.from)
    expect(state.selection.to).toBe(hit3.to)
  })

  it('syncs transientReveal via appendTransaction when caret click or doc edit moves current hit', () => {
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 2, 'toc-id': 'sec-a' }, schema.text('Section A')),
      schema.node('paragraph', null, schema.text('hidden needle one')),
      schema.node('heading', { level: 2, 'toc-id': 'sec-b' }, schema.text('Section B')),
      schema.node('paragraph', null, schema.text('hidden needle two')),
      schema.node('heading', { level: 2, 'toc-id': 'sec-c' }, schema.text('Section C')),
      schema.node('paragraph', null, schema.text('open needle three'))
    ])

    let state = EditorState.create({
      doc,
      plugins: [
        createHeadingFoldPlugin({
          documentId: 'caret-find-sync',
          initialFoldedIds: new Set(['sec-a', 'sec-b'])
        }),
        createCaretFindPlugin()
      ]
    })
    const run = (fn: (state: EditorState, tr: Transaction) => unknown) => {
      const tr = state.tr
      fn(state, tr)
      state = state.apply(tr)
    }

    run(openFindTr)
    run((s, tr) => setFindQueryTr(s, tr, 'needle'))
    expect(caretFindPluginKey.getState(state)?.current).toBe(0)
    expect([...getFoldedIds(state)]).toEqual(['sec-b'])

    // Caret click into open sec-c moves current hit to index 2 and clears transientReveal (sec-a re-folds).
    const secCBodyPos =
      doc.child(0).nodeSize +
      doc.child(1).nodeSize +
      doc.child(2).nodeSize +
      doc.child(3).nodeSize +
      doc.child(4).nodeSize +
      2
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, secCBodyPos)))
    expect(caretFindPluginKey.getState(state)?.current).toBe(2)
    expect([...getFoldedIds(state)].sort()).toEqual(['sec-a', 'sec-b'])
    expect(headingFoldPluginKey.getState(state)!.transientReveal.has('caret-find')).toBe(false)

    // Caret click onto sec-b heading moves current hit to index 1 (inside folded sec-b) and transiently reveals sec-b.
    const secBHeadingPos = doc.child(0).nodeSize + doc.child(1).nodeSize + 2
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, secBHeadingPos)))
    expect(caretFindPluginKey.getState(state)?.current).toBe(1)
    expect([...getFoldedIds(state)]).toEqual(['sec-a'])

    // Deleting the hit inside sec-b moves current to open sec-c and clears transientReveal.
    const hitInB = caretFindPluginKey.getState(state)!.hits[1]
    state = state.apply(state.tr.delete(hitInB.from, hitInB.to))
    expect([...getFoldedIds(state)].sort()).toEqual(['sec-a', 'sec-b'])
    expect(headingFoldPluginKey.getState(state)!.transientReveal.has('caret-find')).toBe(false)
  })
})
