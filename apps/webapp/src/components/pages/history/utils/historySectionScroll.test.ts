import {
  closeFindTr,
  createCaretFindPlugin,
  openFindTr,
  setFindQueryTr
} from '@components/TipTap/extensions/caret-find/caret-find-plugin'
import {
  createHeadingFoldPlugin,
  getFoldedIds,
  hasFoldOverride,
  headingFoldPluginKey
} from '@components/TipTap/extensions/heading-fold'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { type Decoration, EditorView } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

import {
  buildSectionFocusDecorations,
  clearHistorySectionFolds,
  collectHistorySectionFoldIds,
  createHistorySectionFoldSession,
  patchHistorySectionSubheadingFolds,
  revealFoldedSectionsAtPos,
  setHistorySectionFolds
} from './historySectionFocus'
import {
  computeScrollTopForTarget,
  DESKTOP_SECTION_TOP_PADDING_PX,
  getSectionScrollTopPadding,
  MAX_SETTLE_CORRECTIONS,
  MOBILE_SECTION_TOP_PADDING_PX,
  resolveChildElementAtOffset,
  resolveScrollTargetElement,
  scheduleHistorySectionScroll,
  SETTLE_IDLE_MS,
  SETTLE_TIMEOUT_MS
} from './historySectionScroll'
import { lookupUniqueSectionRanges } from './sectionRanges'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
    heading: {
      group: 'block',
      content: 'text*',
      attrs: { level: { default: 1 }, 'toc-id': { default: null } },
      toDOM: (node) => [`h${node.attrs.level}`, { 'data-toc-id': node.attrs['toc-id'] }, 0]
    },
    text: { group: 'inline' }
  }
})

const heading = (level: number, text: string, tocId: string) => ({
  type: 'heading',
  attrs: { level, 'toc-id': tocId },
  content: [{ type: 'text', text }]
})

const para = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }]
})

type DecInternal = Decoration & {
  type?: {
    attrs?: { class?: string }
    toDOM?: () => HTMLElement
  }
}

const decoAttrs = (d: Decoration) => (d as DecInternal).type?.attrs
const renderWidget = (d: Decoration): HTMLElement | null => {
  const fn = (d as DecInternal).type?.toDOM
  return typeof fn === 'function' ? fn() : null
}

describe('historySectionScroll', () => {
  it('folds all non-target sections while keeping title, strict ancestors, target, and optional sub-headings open', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-title'),
        para('Doc intro'),
        heading(2, 'Chapter 1', 'h-ch1'),
        para('Ch1 body'),
        heading(3, 'Ch1 Sub', 'h-ch1-sub'),
        para('Ch1 sub body'),
        heading(2, 'Chapter 2', 'h-ch2'),
        para('Ch2 intro'),
        heading(4, 'Ch2 Deep Skip', 'h-ch2-deep'),
        para('Deep body'),
        heading(3, 'Target Section', 'h-target'),
        para('Target body'),
        heading(4, 'Child A', 'h-child-a'),
        para('Child A body'),
        heading(5, 'Grandchild A1', 'h-grand-a1'),
        para('Grandchild body'),
        heading(3, 'Next Sibling', 'h-sib'),
        para('Sibling body'),
        heading(2, 'Chapter 3', 'h-ch3'),
        para('Ch3 body')
      ]
    })

    const lookup = lookupUniqueSectionRanges(doc, 'h-target')
    if (lookup.status !== 'found') throw new Error('expected h-target')

    // Flat mode: h-title (i=0), h-ch2 (strict ancestor), and h-target stay open;
    // child sub-headings (h-child-a, h-grand-a1), level-jump sibling (h-ch2-deep),
    // and all sibling chapters fold.
    const flatFolds = collectHistorySectionFoldIds(doc, lookup.ranges, 'h-target', false)
    expect(Array.from(flatFolds).sort()).toEqual([
      'h-ch1',
      'h-ch1-sub',
      'h-ch2-deep',
      'h-ch3',
      'h-child-a',
      'h-grand-a1',
      'h-sib'
    ])

    // Sub-headings mode: h-child-a and h-grand-a1 stay open alongside h-target and h-ch2.
    const subFolds = collectHistorySectionFoldIds(doc, lookup.ranges, 'h-target', true)
    expect(Array.from(subFolds).sort()).toEqual([
      'h-ch1',
      'h-ch1-sub',
      'h-ch2-deep',
      'h-ch3',
      'h-sib'
    ])
  })

  it('keeps a later H1 ancestor open while folding an earlier H1 sibling', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-title'),
        para('Intro'),
        heading(1, 'Part 1', 'h-part1'),
        para('Part 1 body'),
        heading(1, 'Part 2', 'h-part2'),
        para('Part 2 intro'),
        heading(2, 'Target inside Part 2', 'h-target'),
        para('Target body')
      ]
    })

    const lookup = lookupUniqueSectionRanges(doc, 'h-target')
    if (lookup.status !== 'found') throw new Error('expected h-target')

    const folds = collectHistorySectionFoldIds(doc, lookup.ranges, 'h-target', false)
    expect(Array.from(folds).sort()).toEqual(['h-part1'])
  })

  it('protects child-0 H1 from duplicate toc-id, pops untagged legacy headings, and folds title-less child-0 H2 siblings', () => {
    // 1. Duplicate toc-id matching child-0 H1 must NOT enter foldIds (would hide the whole doc).
    const dupDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-dup'),
        para('Intro'),
        heading(2, 'Target', 'h-target'),
        para('Target body'),
        heading(2, 'Other sharing title id', 'h-dup'),
        para('Other body')
      ]
    })
    const dupLookup = lookupUniqueSectionRanges(dupDoc, 'h-target')
    if (dupLookup.status !== 'found') throw new Error('expected h-target')
    expect(
      collectHistorySectionFoldIds(dupDoc, dupLookup.ranges, 'h-target', false).has('h-dup')
    ).toBe(false)

    // 2. Untagged intermediate H2 still pops earlier H2 sibling off ancestorStack.
    const untaggedDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-title'),
        heading(2, 'Chapter 1', 'h-ch1'),
        para('Ch1 body'),
        {
          type: 'heading',
          attrs: { level: 2, 'toc-id': null },
          content: [{ type: 'text', text: 'Untagged Ch2' }]
        },
        heading(3, 'Target', 'h-target'),
        para('Target body')
      ]
    })
    const untaggedLookup = lookupUniqueSectionRanges(untaggedDoc, 'h-target')
    if (untaggedLookup.status !== 'found') throw new Error('expected h-target')
    expect(
      Array.from(
        collectHistorySectionFoldIds(untaggedDoc, untaggedLookup.ranges, 'h-target', false)
      )
    ).toEqual(['h-ch1'])

    // 3. Legacy title-less snapshot starting with H2 at index 0 folds H2 First when focusing H2 Second.
    const titlelessDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(2, 'First', 'h-first'),
        para('First body'),
        heading(2, 'Second', 'h-second'),
        para('Second body')
      ]
    })
    const secondLookup = lookupUniqueSectionRanges(titlelessDoc, 'h-second')
    if (secondLookup.status !== 'found') throw new Error('expected h-second')
    expect(
      Array.from(collectHistorySectionFoldIds(titlelessDoc, secondLookup.ranges, 'h-second', false))
    ).toEqual(['h-first'])

    // 4. Legacy title-less snapshot starting with H2 folds closed earlier H2 when focusing an H3 under a later H2.
    const titlelessNestedDoc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(2, 'Ch1', 'h1'),
        para('Ch1 body'),
        heading(2, 'Ch2', 'h2'),
        heading(3, 'Target', 'h3'),
        para('Target body')
      ]
    })
    const nestedTargetLookup = lookupUniqueSectionRanges(titlelessNestedDoc, 'h3')
    if (nestedTargetLookup.status !== 'found') throw new Error('expected h3')
    expect(
      Array.from(
        collectHistorySectionFoldIds(titlelessNestedDoc, nestedTargetLookup.ranges, 'h3', false)
      )
    ).toEqual(['h1'])
  })

  it('composes history-section override with CaretFind transient reveals, patches sub-headings without closing peeked sections, and reveals folded step positions', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-title'),
        heading(2, 'Before', 'h-before'),
        para('Before body'),
        heading(2, 'Target', 'h-target'),
        para('Target needle'),
        heading(3, 'Child', 'h-child'),
        para('Child body'),
        heading(2, 'After', 'h-after'),
        para('After body')
      ]
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const foldPlugin = createHeadingFoldPlugin({
      documentId: 'history:doc-find-crinkle-test',
      initialFoldedIds: new Set(['h-before', 'h-target']),
      pruneStale: false
    })
    const findPlugin = createCaretFindPlugin()
    const state = EditorState.create({ doc, plugins: [foldPlugin, findPlugin] })
    const view = new EditorView(host, { state })
    const editorLike = {
      isDestroyed: false,
      get state() {
        return view.state
      },
      view
    } as unknown as Editor

    const origScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = jest.fn()

    try {
      // Open CaretFind and match inside h-target: CaretFind transiently reveals h-target without mutating baseFolded.
      let tr = view.state.tr
      openFindTr(view.state, tr)
      view.dispatch(tr)
      tr = view.state.tr
      setFindQueryTr(view.state, tr, 'needle')
      view.dispatch(tr)

      expect(Array.from(getFoldedIds(view.state))).toEqual(['h-before'])
      expect(Array.from(headingFoldPluginKey.getState(view.state)!.baseFolded).sort()).toEqual([
        'h-before',
        'h-target'
      ])

      // Applying history-section override with identical effective foldIds still activates the override
      // so closing CaretFind keeps h-target open instead of re-folding it from baseFolded.
      const lookup = lookupUniqueSectionRanges(view.state.doc, 'h-target')
      if (lookup.status !== 'found') throw new Error('expected h-target')

      expect(setHistorySectionFolds(editorLike, new Set(['h-before']))).toBe(true)
      expect(hasFoldOverride(view.state, 'history-section')).toBe(true)

      // Closing CaretFind clears only the transient reveal; history-section override keeps h-target open.
      tr = view.state.tr
      closeFindTr(view.state, tr)
      view.dispatch(tr)
      expect(getFoldedIds(view.state).has('h-target')).toBe(false)
      expect(hasFoldOverride(view.state, 'history-section')).toBe(true)

      // Apply full flat folds, then simulate user peeking at h-before (removing it from override).
      const flatIds = collectHistorySectionFoldIds(view.state.doc, lookup.ranges, 'h-target', false)
      setHistorySectionFolds(editorLike, flatIds)
      setHistorySectionFolds(editorLike, new Set(['h-child', 'h-after']))

      // Patching includeSubheadings=true unfolds ONLY h-child and keeps h-before open and h-after folded.
      expect(patchHistorySectionSubheadingFolds(editorLike, lookup.ranges, 'h-target', true)).toBe(
        true
      )
      expect(Array.from(getFoldedIds(view.state))).toEqual(['h-after'])

      // Patching includeSubheadings=false re-folds ONLY h-child (still leaving peeked h-before open!).
      expect(patchHistorySectionSubheadingFolds(editorLike, lookup.ranges, 'h-target', false)).toBe(
        true
      )
      expect(Array.from(getFoldedIds(view.state)).sort()).toEqual(['h-after', 'h-child'])

      // Stepping into folded h-child body reveals h-child inside the active override without touching baseFolded.
      const childLookup = lookupUniqueSectionRanges(view.state.doc, 'h-child')
      if (childLookup.status !== 'found') throw new Error('expected h-child')
      expect(revealFoldedSectionsAtPos(editorLike, childLookup.ranges.headingEndPos + 2)).toBe(true)
      expect(getFoldedIds(view.state).has('h-child')).toBe(false)
      expect(hasFoldOverride(view.state, 'history-section')).toBe(true)
      expect(Array.from(headingFoldPluginKey.getState(view.state)!.baseFolded).sort()).toEqual([
        'h-before',
        'h-target'
      ])
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView
      view.destroy()
      host.remove()
    }
  })

  it('applies history-section override without mutating baseFolded and restores saved folds cleanly on clear/exit', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(1, 'Doc Title', 'h-title'),
        heading(2, 'Before', 'h-before'),
        para('Before body'),
        heading(2, 'Target', 'h-target'),
        para('Target body'),
        heading(2, 'After', 'h-after'),
        para('After body')
      ]
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const plugin = createHeadingFoldPlugin({
      documentId: 'history:doc-crinkle-test',
      initialFoldedIds: new Set(['h-before']),
      pruneStale: false
    })
    const state = EditorState.create({ doc, plugins: [plugin] })
    const view = new EditorView(host, { state })
    const editorLike = {
      isDestroyed: false,
      get state() {
        return view.state
      },
      view
    } as unknown as Editor

    try {
      const lookup = lookupUniqueSectionRanges(view.state.doc, 'h-target')
      if (lookup.status !== 'found') throw new Error('expected h-target')

      const foldIds = collectHistorySectionFoldIds(view.state.doc, lookup.ranges, 'h-target', false)
      expect(setHistorySectionFolds(editorLike, foldIds)).toBe(true)

      expect(hasFoldOverride(view.state, 'history-section')).toBe(true)
      expect(Array.from(getFoldedIds(view.state)).sort()).toEqual(['h-after', 'h-before'])
      expect(Array.from(headingFoldPluginKey.getState(view.state)!.baseFolded)).toEqual([
        'h-before'
      ])
      // Target body stays visible while Before/After render crinkles.
      expect(host.querySelectorAll('.heading-fold-crinkle').length).toBe(2)
      expect(host.querySelectorAll('.heading-fold-hidden').length).toBe(2)

      // Redundant apply with identical set while override is active is a no-op.
      expect(setHistorySectionFolds(editorLike, foldIds)).toBe(false)

      // Clearing the override restores pre-section saved folds cleanly.
      expect(clearHistorySectionFolds(editorLike)).toBe(true)
      expect(hasFoldOverride(view.state, 'history-section')).toBe(false)
      expect(Array.from(getFoldedIds(view.state))).toEqual(['h-before'])
      expect(host.querySelectorAll('.heading-fold-crinkle').length).toBe(1)

      // Session lifecycle: sync -> revealMissing -> sync -> exit.
      const session = createHistorySectionFoldSession()
      expect(session.isActive(editorLike)).toBe(false)
      session.sync(editorLike, {
        baseKey: 'section:1:h-target',
        ranges: lookup.ranges,
        sectionTocId: 'h-target',
        showSubheadings: false
      })
      expect(session.isActive(editorLike)).toBe(true)
      expect(Array.from(getFoldedIds(view.state)).sort()).toEqual(['h-after', 'h-before'])

      session.revealMissing(editorLike)
      expect(session.isActive(editorLike)).toBe(false)
      expect(Array.from(getFoldedIds(view.state))).toEqual(['h-before'])

      session.sync(editorLike, {
        baseKey: 'section:1:h-target',
        ranges: lookup.ranges,
        sectionTocId: 'h-target',
        showSubheadings: false
      })
      expect(session.isActive(editorLike)).toBe(true)
      session.exit(editorLike)
      expect(session.isActive(editorLike)).toBe(false)
      expect(hasFoldOverride(view.state, 'history-section')).toBe(false)
      expect(Array.from(getFoldedIds(view.state))).toEqual(['h-before'])
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it('builds aria-hidden section boundary widgets with zero sr-only elements and sub-heading span', () => {
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        heading(2, 'Parent', 'h-parent'),
        para('Body'),
        heading(3, 'Child', 'h-child'),
        para('Child body'),
        heading(2, 'Leaf', 'h-leaf'),
        para('Leaf body')
      ]
    })

    const parent = lookupUniqueSectionRanges(doc, 'h-parent')
    if (parent.status !== 'found') throw new Error('expected h-parent')

    const flatDecos = buildSectionFocusDecorations(parent.ranges, 'h-parent', false)
    expect(flatDecos).toHaveLength(3)
    expect(flatDecos[0].from).toBe(parent.ranges.flat.from)
    expect(flatDecos[1].from).toBe(parent.ranges.headingPos)
    expect(flatDecos[1].to).toBe(parent.ranges.headingEndPos)
    expect(decoAttrs(flatDecos[1])?.class).toBe('history-section-focused-heading')
    expect(flatDecos[2].from).toBe(parent.ranges.flat.to)

    const startFlatEl = renderWidget(flatDecos[0])
    const endFlatEl = renderWidget(flatDecos[2])
    expect(startFlatEl?.getAttribute('aria-hidden')).toBe('true')
    expect(startFlatEl?.contentEditable).toBe('false')
    expect(startFlatEl?.querySelector('.sr-only')).toBeNull()
    expect(startFlatEl?.textContent).toBe('Focused section')
    expect(endFlatEl?.getAttribute('aria-hidden')).toBe('true')
    expect(endFlatEl?.textContent).toBe('End of section')

    const subDecos = buildSectionFocusDecorations(parent.ranges, 'h-parent', true)
    expect(subDecos[2].from).toBe(parent.ranges.nested.to)
    expect(renderWidget(subDecos[0])?.textContent).toBe('Focused section · including sub-headings')

    // Leaf heading keeps plain "Focused section" label even if includeSubheadings is true.
    const leaf = lookupUniqueSectionRanges(doc, 'h-leaf')
    if (leaf.status !== 'found') throw new Error('expected h-leaf')
    const leafDecos = buildSectionFocusDecorations(leaf.ranges, 'h-leaf', true)
    expect(renderWidget(leafDecos[0])?.textContent).toBe('Focused section')
  })

  it('resolves depth-0 domAtPos child block instead of returning the .ProseMirror root or folded/crinkle elements', () => {
    const root = document.createElement('div')
    root.className = 'ProseMirror'
    const firstBlock = document.createElement('h1')
    const crinkle = document.createElement('div')
    crinkle.className = 'heading-fold-crinkle'
    const hiddenPara = document.createElement('p')
    hiddenPara.className = 'heading-fold-hidden'
    const boundary = document.createElement('div')
    boundary.className = 'history-section-boundary history-section-boundary--start'
    const targetHeading = document.createElement('h2')
    const bodyPara = document.createElement('p')
    root.append(firstBlock, crinkle, hiddenPara, boundary, targetHeading, bodyPara)

    // Offset landing on a crinkle, hidden folded block, or boundary resolves forward to the visible heading.
    expect(resolveChildElementAtOffset(root, 1)).toBe(targetHeading)
    expect(resolveChildElementAtOffset(root, 2)).toBe(targetHeading)
    expect(resolveChildElementAtOffset(root, 3)).toBe(targetHeading)
    // Offset past the end falls back to the last visible block child.
    expect(resolveChildElementAtOffset(root, 6)).toBe(bodyPara)

    const fakeEditor = {
      isDestroyed: false,
      state: { doc: { content: { size: 50 } } },
      view: {
        dom: root,
        nodeDOM: () => null,
        domAtPos: () => ({ node: root, offset: 1 })
      }
    } as unknown as Editor

    expect(resolveScrollTargetElement(fakeEditor, 20)).toBe(targetHeading)
  })

  it('computes desktop and mobile top-padded scroll offsets and clamped centers', () => {
    const origInnerWidth = window.innerWidth
    try {
      const desktopScroller = document.createElement('div')
      desktopScroller.className = 'editorWrapper'
      const mobileScroller = document.createElement('div')
      mobileScroller.className = 'editor editorWrapper history-mobile-editor'

      Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
      expect(getSectionScrollTopPadding(desktopScroller)).toBe(DESKTOP_SECTION_TOP_PADDING_PX)
      expect(getSectionScrollTopPadding(mobileScroller)).toBe(MOBILE_SECTION_TOP_PADDING_PX)

      expect(
        computeScrollTopForTarget({
          scrollerScrollTop: 100,
          scrollerTop: 80,
          scrollerClientHeight: 600,
          targetTop: 500,
          targetHeight: 40,
          block: 'start',
          topPadding: 32
        })
      ).toBe(488)

      expect(
        computeScrollTopForTarget({
          scrollerScrollTop: 0,
          scrollerTop: 80,
          scrollerClientHeight: 600,
          targetTop: 90,
          targetHeight: 40,
          block: 'start',
          topPadding: 32
        })
      ).toBe(0)

      expect(
        computeScrollTopForTarget({
          scrollerScrollTop: 200,
          scrollerTop: 100,
          scrollerClientHeight: 600,
          targetTop: 500,
          targetHeight: 40,
          block: 'center',
          topPadding: 32
        })
      ).toBe(320)
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true })
    }
  })

  it('gates section scroll on visibility, keeps bottom-of-doc settle alive, caps timeout/corrections, and cancels cleanly', () => {
    jest.useFakeTimers()
    const origRaf = globalThis.requestAnimationFrame
    const origCaf = globalThis.cancelAnimationFrame
    const origRO = globalThis.ResizeObserver
    const origInnerWidth = window.innerWidth

    let nextRafId = 1
    const rafMap = new Map<number, FrameRequestCallback>()
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafMap.set(id, cb)
      return id
    }
    globalThis.cancelAnimationFrame = (id: number) => {
      rafMap.delete(id)
    }

    let resizeCb: ResizeObserverCallback | null = null
    const disconnectSpy = jest.fn()
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCb = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnectSpy()
      }
    } as unknown as typeof ResizeObserver

    const flushOneRaf = () => {
      const entries = Array.from(rafMap.entries())
      rafMap.clear()
      for (const [, cb] of entries) cb(performance.now())
    }

    const scroller = document.createElement('div')
    scroller.className = 'editorWrapper'
    const host = document.createElement('div')
    host.className = 'tiptap__editor hidden'
    const pm = document.createElement('div')
    pm.className = 'ProseMirror'
    const h2 = document.createElement('h2')
    pm.appendChild(h2)
    host.appendChild(pm)
    scroller.appendChild(host)
    document.body.appendChild(scroller)

    try {
      Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })

      let scrollTop = 0
      let scrollHeight = 3000
      let targetVisualTop = 600
      Object.defineProperty(scroller, 'scrollTop', {
        get: () => scrollTop,
        set: (v: number) => {
          scrollTop = v
        },
        configurable: true
      })
      Object.defineProperty(scroller, 'scrollHeight', {
        get: () => scrollHeight,
        configurable: true
      })
      Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true })
      scroller.getBoundingClientRect = () =>
        ({ top: 100, height: 600, bottom: 700, left: 0, right: 800, width: 800 }) as DOMRect
      const scrollToSpy = jest.fn((opts?: ScrollToOptions) => {
        if (opts && typeof opts.top === 'number') {
          const maxTop = Math.max(0, scrollHeight - 600)
          const clamped = Math.max(0, Math.min(opts.top, maxTop))
          const delta = clamped - scrollTop
          scrollTop = clamped
          targetVisualTop -= delta
        }
      })
      scroller.scrollTo = scrollToSpy as unknown as typeof scroller.scrollTo

      h2.getBoundingClientRect = () =>
        ({
          top: targetVisualTop,
          height: 36,
          bottom: targetVisualTop + 36,
          left: 0,
          right: 600,
          width: 600
        }) as DOMRect
      h2.getClientRects = () => [{ width: 600, height: 36 }] as unknown as DOMRectList

      const fakeEditor = {
        isDestroyed: false,
        state: { doc: { content: { size: 40 } } },
        view: {
          dom: pm,
          nodeDOM: () => h2,
          domAtPos: () => ({ node: h2, offset: 0 })
        }
      } as unknown as Editor

      // 1. While host has `.hidden`, 2 rAFs abort cleanly: no scroll, no onLanded, onDone called once.
      const hiddenLanded = jest.fn()
      const hiddenDone = jest.fn()
      const cancelHidden = scheduleHistorySectionScroll({
        editor: fakeEditor,
        targetPos: 10,
        onLanded: hiddenLanded,
        onDone: hiddenDone
      })
      flushOneRaf()
      flushOneRaf()
      expect(scrollToSpy).not.toHaveBeenCalled()
      expect(hiddenLanded).not.toHaveBeenCalled()
      expect(hiddenDone).toHaveBeenCalledTimes(1)
      cancelHidden()
      expect(hiddenDone).toHaveBeenCalledTimes(1)

      // 2. Early cancel before 2nd rAF prevents scroll and invokes onDone once.
      host.classList.remove('hidden')
      const earlyLanded = jest.fn()
      const earlyDone = jest.fn()
      const cancelEarly = scheduleHistorySectionScroll({
        editor: fakeEditor,
        targetPos: 10,
        onLanded: earlyLanded,
        onDone: earlyDone
      })
      flushOneRaf()
      cancelEarly()
      flushOneRaf()
      expect(scrollToSpy).not.toHaveBeenCalled()
      expect(earlyLanded).not.toHaveBeenCalled()
      expect(earlyDone).toHaveBeenCalledTimes(1)

      // 3. Once visible, waits 2 rAFs, lands with `instant`, settles drift, and cancels on wheel.
      const onLanded = jest.fn()
      const onDone = jest.fn()
      const cancelVisible = scheduleHistorySectionScroll({
        editor: fakeEditor,
        targetPos: 10,
        onLanded,
        onDone
      })

      flushOneRaf()
      expect(scrollToSpy).not.toHaveBeenCalled()
      flushOneRaf()
      expect(onLanded).toHaveBeenCalledTimes(1)
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 468, behavior: 'instant' })

      // Simulate lazy image expanding above target (+200px drift).
      targetVisualTop += 200
      resizeCb?.([], {} as ResizeObserver)
      jest.advanceTimersByTime(SETTLE_IDLE_MS)
      expect(scrollToSpy).toHaveBeenCalledTimes(2)
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 668, behavior: 'instant' })

      // User wheel interaction cancels the settle loop immediately and fires onDone once.
      window.dispatchEvent(new Event('wheel'))
      expect(disconnectSpy).toHaveBeenCalledTimes(1)
      expect(onDone).toHaveBeenCalledTimes(1)
      targetVisualTop += 200
      resizeCb?.([], {} as ResizeObserver)
      jest.advanceTimersByTime(SETTLE_IDLE_MS)
      expect(scrollToSpy).toHaveBeenCalledTimes(2)
      cancelVisible()
      expect(onDone).toHaveBeenCalledTimes(1)

      // 4. Bottom-of-doc section: `!canMove` on initial ResizeObserver fire must NOT kill the loop
      // so later lazy-media expansion (growing `scrollHeight`) still corrects within budget.
      scrollToSpy.mockClear()
      disconnectSpy.mockClear()
      scrollHeight = 1000
      scrollTop = 0
      targetVisualTop = 900
      const bottomDone = jest.fn()
      const cancelBottom = scheduleHistorySectionScroll({
        editor: fakeEditor,
        targetPos: 10,
        onDone: bottomDone
      })
      flushOneRaf()
      flushOneRaf()
      // Clamped at maxTop = 400; targetVisualTop is now 500 (still below topPadding).
      expect(scrollToSpy).toHaveBeenCalledTimes(1)
      expect(scrollTop).toBe(400)

      // Initial ResizeObserver fire hits `!canMove`: observer must stay alive!
      resizeCb?.([], {} as ResizeObserver)
      jest.advanceTimersByTime(SETTLE_IDLE_MS)
      expect(disconnectSpy).not.toHaveBeenCalled()
      expect(bottomDone).not.toHaveBeenCalled()
      expect(scrollToSpy).toHaveBeenCalledTimes(1)

      // Lazy image above expands `scrollHeight` by 500px and pushes target down 500px: now movable!
      scrollHeight = 1500
      targetVisualTop += 500
      resizeCb?.([], {} as ResizeObserver)
      jest.advanceTimersByTime(SETTLE_IDLE_MS)
      expect(scrollToSpy).toHaveBeenCalledTimes(2)
      expect(scrollTop).toBe(900)

      // Hard timeout cap disconnects observer and calls onDone once.
      jest.advanceTimersByTime(SETTLE_TIMEOUT_MS)
      expect(disconnectSpy).toHaveBeenCalledTimes(1)
      expect(bottomDone).toHaveBeenCalledTimes(1)
      cancelBottom()

      // 5. Respects MAX_SETTLE_CORRECTIONS cap even without user input.
      scrollToSpy.mockClear()
      disconnectSpy.mockClear()
      scrollHeight = 3000
      scrollTop = 0
      targetVisualTop = 600
      const cancelCap = scheduleHistorySectionScroll({
        editor: fakeEditor,
        targetPos: 10
      })
      flushOneRaf()
      flushOneRaf()
      expect(scrollToSpy).toHaveBeenCalledTimes(1)
      for (let i = 0; i < MAX_SETTLE_CORRECTIONS + 2; i += 1) {
        targetVisualTop += 80
        resizeCb?.([], {} as ResizeObserver)
        jest.advanceTimersByTime(SETTLE_IDLE_MS)
      }
      expect(scrollToSpy).toHaveBeenCalledTimes(1 + MAX_SETTLE_CORRECTIONS)
      expect(disconnectSpy).toHaveBeenCalledTimes(1)
      cancelCap()
    } finally {
      scroller.remove()
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true })
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCaf
      globalThis.ResizeObserver = origRO
      jest.useRealTimers()
    }
  })
})
