import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'

import { headingFoldPluginKey, revealFoldIds, toggleFold } from './fold-state'
import { createHeadingFoldPlugin } from './heading-fold-plugin'
import type { ToggleFoldOptions } from './types'

const TocHeading = Heading.extend({
  addAttributes() {
    return { ...this.parent?.(), 'toc-id': { default: null } }
  }
})
const schema = getSchema([Document, Paragraph, Text, TocHeading])

const doc = schema.nodeFromJSON({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, 'toc-id': 'a' }, content: [{ type: 'text', text: 'A' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'body' }] },
    { type: 'heading', attrs: { level: 2, 'toc-id': 'b' }, content: [{ type: 'text', text: 'B' }] },
    { type: 'heading', attrs: { level: 2, 'toc-id': 'c' }, content: [{ type: 'text', text: 'C' }] }
  ]
})

const freshState = () =>
  EditorState.create({
    doc,
    plugins: [createHeadingFoldPlugin({ documentId: 'test', initialFoldedIds: new Set() })]
  })

const mountView = (state: EditorState) => new EditorView(document.createElement('div'), { state })

const toggle = (view: EditorView, id = 'a', extra?: ToggleFoldOptions) =>
  view.dispatch(toggleFold(view.state.tr, id, extra))

const foldOf = (view: EditorView, id = 'a') => {
  const state = headingFoldPluginKey.getState(view.state)!
  return { folded: state.foldedIds.has(id), animating: state.animating.has(id) }
}

// Tiptap's unmount and mount build a new view from the same plugin. Each view must end its
// own fold animations, or `toggle` ignores the section from then on.
describe('heading fold across a view rebuild', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('folds and unfolds in a view built after another was destroyed', () => {
    const first = mountView(freshState())
    first.destroy()
    const view = mountView(first.state)

    toggle(view)
    jest.advanceTimersByTime(500)
    expect(foldOf(view)).toEqual({ folded: true, animating: false })

    toggle(view)
    jest.advanceTimersByTime(500)
    expect(foldOf(view)).toEqual({ folded: false, animating: false })
    view.destroy()
  })

  it('ends a fold that a rebuild cut off mid-animation', () => {
    const first = mountView(freshState())
    toggle(first)
    first.destroy()
    const view = mountView(first.state)

    jest.advanceTimersByTime(500)
    expect(foldOf(view)).toEqual({ folded: true, animating: false })
    view.destroy()
  })
})

describe('heading fold lifecycle, widget reuse, and invariants', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('reuses the widget DOM node and DecorationSet across folding -> folded -> unfolding', () => {
    const view = mountView(freshState())

    toggle(view)
    const foldingWidget = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')
    const decosWhileFolding = headingFoldPluginKey.getState(view.state)!.decos
    expect(foldingWidget).not.toBeNull()
    expect(foldingWidget?.dataset.foldPhase).toBe('folding')
    expect(foldingWidget?.getAttribute('role')).toBe('button')
    expect(foldingWidget?.getAttribute('aria-label')).toBe('Unfold "A"')

    jest.advanceTimersByTime(500)
    const settledWidget = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')
    const decosWhenFolded = headingFoldPluginKey.getState(view.state)!.decos
    expect(settledWidget).toBe(foldingWidget)
    expect(decosWhenFolded).toBe(decosWhileFolding)
    expect(settledWidget?.dataset.foldPhase).toBe('folded')

    toggle(view)
    const unfoldingWidget = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')
    const decosWhileUnfolding = headingFoldPluginKey.getState(view.state)!.decos
    expect(unfoldingWidget).toBe(foldingWidget)
    expect(decosWhileUnfolding).toBe(decosWhileFolding)
    expect(unfoldingWidget?.dataset.foldPhase).toBe('unfolding')

    jest.advanceTimersByTime(500)
    expect(view.dom.querySelector('.heading-fold-crinkle')).toBeNull()
    view.destroy()
  })

  it('reverses smoothly mid-animation without getting stuck', () => {
    const view = mountView(freshState())

    toggle(view)
    expect(headingFoldPluginKey.getState(view.state)!.animating.get('a')).toBe('folding')

    jest.advanceTimersByTime(100)
    toggle(view)
    expect(headingFoldPluginKey.getState(view.state)!.animating.get('a')).toBe('unfolding')

    // Crinkle unfoldOnly click while already unfolding must not slam the section shut again.
    toggle(view, 'a', { unfoldOnly: true })
    expect(headingFoldPluginKey.getState(view.state)!.animating.get('a')).toBe('unfolding')

    jest.advanceTimersByTime(500)
    expect(foldOf(view)).toEqual({ folded: false, animating: false })
    view.destroy()
  })

  it('bypasses animation synchronously when instant (reduced motion) is set', () => {
    const view = mountView(freshState())

    toggle(view, 'a', { instant: true })
    expect(foldOf(view)).toEqual({ folded: true, animating: false })
    expect(view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')?.dataset.foldPhase).toBe(
      'folded'
    )

    toggle(view, 'a', { instant: true })
    expect(foldOf(view)).toEqual({ folded: false, animating: false })
    expect(view.dom.querySelector('.heading-fold-crinkle')).toBeNull()
    view.destroy()
  })

  it('lifts the caret out of a newly folded body onto the heading line', () => {
    const view = mountView(freshState())
    // Place caret inside the paragraph "body" (pos 5 is inside the paragraph under heading A)
    const bodyPos = doc.child(0).nodeSize + 2
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, bodyPos)))
    expect(view.state.selection.from).toBe(bodyPos)

    toggle(view, 'a', { instant: true })
    // Selection should now sit at the end of heading A (pos 2), never inside hidden body
    const headingEnd = doc.child(0).nodeSize - 1
    expect(view.state.selection.from).toBe(headingEnd)
    expect(view.state.selection.to).toBe(headingEnd)
    view.destroy()
  })

  it('refuses to fold a section with zero body blocks', () => {
    const view = mountView(freshState())
    // Heading B is followed immediately by heading C (0 body blocks)
    toggle(view, 'b', { instant: true })
    expect(foldOf(view, 'b')).toEqual({ folded: false, animating: false })
    expect(view.dom.querySelector('.heading-fold-crinkle')).toBeNull()
    view.destroy()
  })

  it('mounts sanitized facet content during fold and strips all cloned content at rest', () => {
    // Use a NodeView-backed paragraph (ignoreMutation) so injecting media/live-region DOM mirrors
    // real TipTap embed NodeViews without triggering ProseMirror DOMObserver reparses.
    const view = new EditorView(document.createElement('div'), {
      state: freshState(),
      nodeViews: {
        paragraph: (node) => {
          const dom = document.createElement('p')
          dom.id = 'orig-body-id'
          dom.textContent = node.textContent
          const status = document.createElement('span')
          status.setAttribute('role', 'status')
          status.setAttribute('aria-live', 'polite')
          const frame = document.createElement('iframe')
          dom.append(status, frame)
          return { dom, ignoreMutation: () => true }
        }
      }
    })

    toggle(view, 'a', { contentHeight: 140, trailingBlocks: 1 })
    const widget = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')!
    const clones = widget.querySelectorAll('.heading-fold-facet__content')
    expect(clones.length).toBeGreaterThan(0)
    expect(widget.querySelector('#orig-body-id')).toBeNull()
    expect(widget.querySelector('[role="status"], [aria-live]')).toBeNull()
    expect(widget.querySelector('iframe')).toBeNull()
    expect(widget.querySelectorAll('.heading-fold-media-stub').length).toBe(clones.length)

    jest.advanceTimersByTime(600)
    expect(widget.dataset.foldPhase).toBe('folded')
    expect(widget.querySelectorAll('.heading-fold-facet__content').length).toBe(0)
    view.destroy()
  })

  it('guards Enter/Delete/Backspace boundaries around folded sections and syncs renamed labels', () => {
    const view = mountView(freshState())
    toggle(view, 'a', { instant: true })

    // Place caret at end of folded heading A (pos 2) and rename heading A -> "Alpha"
    const headingEnd = doc.child(0).nodeSize - 1
    view.dispatch(view.state.tr.insertText('lpha', headingEnd))
    const widget = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')!
    expect(widget.getAttribute('aria-label')).toBe('Unfold "Alpha"')

    // Delete at end of folded heading must be intercepted (refuse pulling hidden body up)
    const props = view.someProp('handleKeyDown')
    expect(props).toBeDefined()
    view.endOfTextblock = () => true
    const deleteHandled = view.someProp('handleKeyDown', (fn) =>
      fn(view, new KeyboardEvent('keydown', { key: 'Delete' }))
    )
    expect(deleteHandled).toBe(true)

    // Backspace at start of heading B immediately after folded section A must be intercepted
    const headingBStart = view.state.doc.child(0).nodeSize + view.state.doc.child(1).nodeSize + 1
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, headingBStart)))
    const backspaceHandled = view.someProp('handleKeyDown', (fn) =>
      fn(view, new KeyboardEvent('keydown', { key: 'Backspace' }))
    )
    expect(backspaceHandled).toBe(true)

    // Enter at end of folded heading A must unfold section A instead of trapping caret in a hidden block
    const alphaEnd = view.state.doc.child(0).nodeSize - 1
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, alphaEnd)))
    const enterHandled = view.someProp('handleKeyDown', (fn) =>
      fn(view, new KeyboardEvent('keydown', { key: 'Enter' }))
    )
    expect(enterHandled).toBe(true)
    expect(headingFoldPluginKey.getState(view.state)!.animating.get('a')).toBe('unfolding')

    jest.advanceTimersByTime(600)
    expect(foldOf(view, 'a')).toEqual({ folded: false, animating: false })
    view.destroy()
  })

  it('animates first crinkle unfold after Tiptap createView plugin reconfiguration on cold reload', () => {
    // Reproduces Tiptap createView(): EditorView mounts with hydrated state + Plugin #1,
    // then immediately calls state.reconfigure({ plugins: [Plugin #2] }) while ProseMirror
    // reuses the mounted keyed crinkle widget DOM node.
    const tallDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'a' },
          content: [{ type: 'text', text: 'Big' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Paragraph one' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Paragraph two' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Paragraph three' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Paragraph four' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Paragraph five' }] },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'b' },
          content: [{ type: 'text', text: 'Next' }]
        }
      ]
    })

    const initialState = EditorState.create({
      doc: tallDoc,
      plugins: [createHeadingFoldPlugin({ documentId: 'cold', initialFoldedIds: new Set(['a']) })]
    })
    const view = mountView(initialState)
    const widgetBefore = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')!
    expect(widgetBefore).not.toBeNull()
    expect(widgetBefore.dataset.foldPhase).toBe('folded')

    // Reconfigure with a brand-new plugin instance (exact Tiptap ExtensionManager.plugins behavior)
    const reconfigured = view.state.reconfigure({
      plugins: [createHeadingFoldPlugin({ documentId: 'cold', initialFoldedIds: new Set(['a']) })]
    })
    view.updateState(reconfigured)

    const widgetAfter = view.dom.querySelector<HTMLElement>('.heading-fold-crinkle')!
    expect(widgetAfter).toBe(widgetBefore)

    // First click on the cold-loaded crinkle must enter `unfolding` and mount facet clones immediately
    widgetAfter.click()
    expect(headingFoldPluginKey.getState(view.state)!.animating.get('a')).toBe('unfolding')
    expect(widgetAfter.dataset.foldPhase).toBe('unfolding')
    expect(widgetAfter.getAttribute('aria-expanded')).toBe('true')
    expect(widgetAfter.querySelectorAll('.heading-fold-facet__content').length).toBeGreaterThan(0)

    jest.advanceTimersByTime(600)
    expect(foldOf(view, 'a')).toEqual({ folded: false, animating: false })
    expect(view.dom.querySelector('.heading-fold-crinkle')).toBeNull()
    view.destroy()
  })

  it('isolates nested folded stubs from parent pleats and leaves zero clones at rest', () => {
    const nestedDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'parent' },
          content: [{ type: 'text', text: 'Parent' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parent intro line' }] },
        {
          type: 'heading',
          attrs: { level: 3, 'toc-id': 'child' },
          content: [{ type: 'text', text: 'Nested Child' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Hidden child line 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Hidden child line 2' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parent closing line' }] },
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'tail' },
          content: [{ type: 'text', text: 'Tail' }]
        }
      ]
    })

    const view = mountView(
      EditorState.create({
        doc: nestedDoc,
        plugins: [
          createHeadingFoldPlugin({
            documentId: 'nested-stub',
            initialFoldedIds: new Set(['child'])
          })
        ]
      })
    )

    // Fold parent while child is already folded (unfold-path stub + fold-path isolation)
    toggle(view, 'parent', { contentHeight: 260, trailingBlocks: 1 })
    const parentWidget = view.dom.querySelector<HTMLElement>(
      '.heading-fold-crinkle[data-fold-id="parent"]'
    )!
    expect(parentWidget).not.toBeNull()
    const directPleats = parentWidget.querySelectorAll(
      ':scope > .heading-fold-stack > .heading-fold-pleat'
    ).length
    // Nested fold stubs must never reuse .heading-fold-pleat / .heading-fold-facet classes
    expect(parentWidget.querySelectorAll('.heading-fold-pleat').length).toBe(directPleats)
    expect(parentWidget.querySelectorAll('.heading-fold-nested-stub').length).toBeGreaterThan(0)
    expect(
      parentWidget.querySelectorAll('.heading-fold-nested-stub .heading-fold-pleat').length
    ).toBe(0)

    jest.advanceTimersByTime(600)
    expect(parentWidget.dataset.foldPhase).toBe('folded')
    expect(parentWidget.querySelectorAll('.heading-fold-facet__content').length).toBe(0)
    expect(parentWidget.querySelectorAll('.heading-fold-nested-stub').length).toBe(0)
    view.destroy()
  })

  it('hides top-level blocks inserted inside a folded section (remote Yjs / local edits)', () => {
    const view = mountView(freshState())
    toggle(view, 'a', { instant: true })

    // Insert a brand-new paragraph inside folded section A (changes doc.content.childCount)
    const insertPos = view.state.doc.child(0).nodeSize + view.state.doc.child(1).nodeSize
    const inserted = schema.nodes.paragraph.create(null, schema.text('Remote inserted block'))
    view.dispatch(view.state.tr.insert(insertPos, inserted))

    const hiddenParagraphs = view.dom.querySelectorAll('p.heading-fold-hidden')
    expect(hiddenParagraphs.length).toBe(2)
    expect(hiddenParagraphs[1]?.textContent).toBe('Remote inserted block')
    view.destroy()
  })

  it('lifts a collapsed caret that lands inside a folded body onto the owning heading', () => {
    const view = mountView(freshState())
    toggle(view, 'a', { instant: true })

    // Simulate a collapsed selection moving into the hidden body paragraph
    const hiddenPos = view.state.doc.child(0).nodeSize + 2
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, hiddenPos)))

    const headingEnd = view.state.doc.child(0).nodeSize - 1
    expect(view.state.selection.from).toBe(headingEnd)
    expect(view.state.selection.to).toBe(headingEnd)
    view.destroy()
  })

  it('keeps foldedIds and sessionRevealed intact across doc replacements when pruneStale is false', () => {
    const onFoldChange = jest.fn()
    const view = mountView(
      EditorState.create({
        doc,
        plugins: [
          createHeadingFoldPlugin({
            documentId: 'history:doc-1',
            initialFoldedIds: new Set(['a']),
            pruneStale: false,
            onFoldChange
          })
        ]
      })
    )

    expect(view.dom.querySelector('.heading-fold-crinkle[data-fold-id="a"]')).not.toBeNull()

    // Simulate switching to an older history snapshot that does not contain heading 'a'.
    const olderDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'b' },
          content: [{ type: 'text', text: 'B' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'older body' }] }
      ]
    })
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, olderDoc.content))

    const stateAfterOlder = headingFoldPluginKey.getState(view.state)!
    expect(stateAfterOlder.foldedIds.has('a')).toBe(true)
    expect(onFoldChange).not.toHaveBeenCalled()
    expect(view.dom.querySelector('.heading-fold-crinkle[data-fold-id="a"]')).toBeNull()

    // Switching back to a snapshot that contains heading 'a' restores its fold decoration.
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))
    expect(headingFoldPluginKey.getState(view.state)!.foldedIds.has('a')).toBe(true)
    expect(view.dom.querySelector('.heading-fold-crinkle[data-fold-id="a"]')).not.toBeNull()
    expect(onFoldChange).not.toHaveBeenCalled()
    view.destroy()
  })

  it('clears stale foldMetrics and animating state on doc replacement when pruneStale is false', () => {
    const view = mountView(
      EditorState.create({
        doc,
        plugins: [
          createHeadingFoldPlugin({
            documentId: 'history:doc-2',
            initialFoldedIds: new Set(['b']),
            pruneStale: false
          })
        ]
      })
    )

    // Seed sessionRevealed via reveal on 'b' and start an active fold animation with custom metrics on 'a'.
    view.dispatch(revealFoldIds(view.state.tr, ['b']))
    toggle(view, 'a', { contentHeight: 420, trailingBlocks: 5 })

    const midAnimState = headingFoldPluginKey.getState(view.state)!
    expect(midAnimState.foldMetrics.get('a')?.height).toBe(420)
    expect(midAnimState.animating.get('a')).toBe('folding')
    expect(midAnimState.sessionRevealed.has('b')).toBe(true)

    // Replacing the document with another snapshot keeps foldedIds + sessionRevealed but resets transient metrics/animations.
    const nextSnapshot = schema.nodeFromJSON({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': 'a' },
          content: [{ type: 'text', text: 'A v2' }]
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'new body 1' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'new body 2' }] }
      ]
    })
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, nextSnapshot.content))

    const afterReplace = headingFoldPluginKey.getState(view.state)!
    expect(afterReplace.foldedIds.has('a')).toBe(true)
    expect(afterReplace.sessionRevealed.has('b')).toBe(true)
    expect(afterReplace.foldMetrics.size).toBe(0)
    expect(afterReplace.animating.size).toBe(0)
    expect(
      view.dom.querySelector<HTMLElement>('.heading-fold-crinkle[data-fold-id="a"]')?.dataset
        .foldPhase
    ).toBe('folded')
    view.destroy()
  })
})
