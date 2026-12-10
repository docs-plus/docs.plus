import {
  createHeadingFoldPlugin,
  getFoldedIds,
  headingFoldPluginKey,
  revealFoldIds,
  toggleFold
} from '@components/TipTap/extensions/heading-fold'
import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { useFocusedHeadingStore, useStore } from '@stores'
import { getSchema } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { EditorState } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'

import {
  arriveAtHeading,
  HEADING_WITH_TOC_ID_SELECTOR,
  revealHeadingAncestors,
  revealHeadingSection,
  scrollToHeading
} from './padHeadingNavigation'

const TocHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      'toc-id': {
        default: null,
        renderHTML: (attrs) => (attrs['toc-id'] ? { 'data-toc-id': attrs['toc-id'] } : {})
      }
    }
  }
})
const schema = getSchema([Document, Paragraph, Text, TocHeading])

function makeRect(top: number, height = 40): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 600,
    width: 600,
    height,
    x: 0,
    y: top,
    toJSON: () => ({})
  } as DOMRect
}

function mountPadDom(options?: { mobile?: boolean }) {
  const wrapper = document.createElement('div')
  wrapper.className = options?.mobile ? 'editor editorWrapper' : 'editorWrapper'

  let scrollTopValue = 0
  Object.defineProperty(wrapper, 'scrollTop', {
    get: () => scrollTopValue,
    set: (v: number) => {
      scrollTopValue = Math.max(0, Math.min(2000, v))
    },
    configurable: true
  })
  Object.defineProperty(wrapper, 'scrollHeight', { value: 2600, configurable: true })
  Object.defineProperty(wrapper, 'clientHeight', { value: 600, configurable: true })
  Object.defineProperty(wrapper, 'clientTop', { value: 0, configurable: true })
  jest.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(makeRect(100, 600))

  const pm = document.createElement('div')
  pm.className = 'ProseMirror'
  wrapper.appendChild(pm)

  // Non-heading element with matching data-toc-id to prove HEADING_WITH_TOC_ID_SELECTOR ignores it.
  const decoyTable = document.createElement('table')
  decoyTable.setAttribute('data-toc-id', 'h2')
  pm.appendChild(decoyTable)

  const headings = new Map<string, { el: HTMLHeadingElement; docY: number }>()
  for (const [id, tag, docY] of [
    ['h1', 'h1', 0],
    ['h2', 'h2', 400],
    ['h3', 'h3', 900]
  ] as const) {
    const el = document.createElement(tag)
    el.setAttribute('data-toc-id', id)
    el.textContent = id
    el.scrollIntoView = jest.fn()
    const entry = { el, docY }
    jest
      .spyOn(el, 'getBoundingClientRect')
      .mockImplementation(() => makeRect(100 + entry.docY - scrollTopValue))
    pm.appendChild(el)
    headings.set(id, entry)
  }

  const scrollTo = jest.fn((arg?: ScrollToOptions | number, y?: number) => {
    const targetTop = typeof arg === 'number' ? (y ?? 0) : (arg?.top ?? 0)
    scrollTopValue = Math.max(0, Math.min(2000, targetTop))
  })
  wrapper.scrollTo = scrollTo as unknown as HTMLElement['scrollTo']

  if (options?.mobile) {
    const root = document.createElement('div')
    root.className = 'mobileLayoutRoot'
    root.appendChild(wrapper)
    document.body.appendChild(root)
  } else {
    document.body.appendChild(wrapper)
  }

  return {
    wrapper,
    pm,
    headings,
    scrollTo,
    getScrollTop: () => scrollTopValue,
    setScrollTop: (v: number) => {
      scrollTopValue = v
    },
    shiftHeadingDocY: (id: string, nextDocY: number) => {
      headings.get(id)!.docY = nextDocY
    }
  }
}

function makeFoldEditor(initialFoldedIds: string[]) {
  const doc = schema.nodeFromJSON({
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, 'toc-id': 'title' },
        content: [{ type: 'text', text: 'Doc Title' }]
      },
      {
        type: 'heading',
        attrs: { level: 2, 'toc-id': 'h2' },
        content: [{ type: 'text', text: 'Parent' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'parent body' }] },
      {
        type: 'heading',
        attrs: { level: 3, 'toc-id': 'h3' },
        content: [{ type: 'text', text: 'Child' }]
      },
      { type: 'paragraph', content: [{ type: 'text', text: 'child body' }] }
    ]
  })
  const wrapper = document.createElement('div')
  wrapper.className = 'editorWrapper'
  let scrollTopValue = 0
  Object.defineProperty(wrapper, 'scrollTop', {
    get: () => scrollTopValue,
    set: (v: number) => {
      scrollTopValue = Math.max(0, Math.min(2000, v))
    },
    configurable: true
  })
  Object.defineProperty(wrapper, 'scrollHeight', { value: 2600, configurable: true })
  Object.defineProperty(wrapper, 'clientHeight', { value: 600, configurable: true })
  Object.defineProperty(wrapper, 'clientTop', { value: 0, configurable: true })
  jest.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(makeRect(100, 600))
  wrapper.scrollTo = jest.fn((arg?: ScrollToOptions | number, y?: number) => {
    const targetTop = typeof arg === 'number' ? (y ?? 0) : (arg?.top ?? 0)
    scrollTopValue = Math.max(0, Math.min(2000, targetTop))
  }) as unknown as HTMLElement['scrollTo']
  document.body.appendChild(wrapper)

  const view = new EditorView(wrapper, {
    state: EditorState.create({
      doc,
      plugins: [
        createHeadingFoldPlugin({
          documentId: 'nav-test-doc',
          initialFoldedIds: new Set(initialFoldedIds)
        })
      ]
    })
  })
  const editor = {
    isDestroyed: false,
    get state() {
      return view.state
    },
    view
  }
  useStore.getState().setWorkspaceEditorSetting('instance', editor)
  return { view, editor, wrapper, getScrollTop: () => scrollTopValue }
}

describe('padHeadingNavigation', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    document.body.innerHTML = ''
    localStorage.clear()
    useFocusedHeadingStore.setState({ focusedHeadingId: null, isScrollLocked: false })
    useStore.getState().setWorkspaceEditorSetting('instance', undefined)
  })

  afterEach(() => {
    // Settle any in-flight landing before clearing timers/DOM so module state stays clean.
    window.dispatchEvent(new Event('wheel'))
    jest.runOnlyPendingTimers()
    jest.useRealTimers()
    jest.restoreAllMocks()
    document.body.innerHTML = ''
    useStore.getState().setWorkspaceEditorSetting('instance', undefined)
  })

  it('matches heading elements only via HEADING_WITH_TOC_ID_SELECTOR and scrolls desktop .editorWrapper manually with lazy-layout correction', () => {
    const dom = mountPadDom()
    const onSettled = jest.fn()

    expect(dom.pm.querySelectorAll(HEADING_WITH_TOC_ID_SELECTOR)).toHaveLength(3)

    scrollToHeading('h2', { lockSpy: true, onSettled })

    expect(useFocusedHeadingStore.getState()).toMatchObject({
      focusedHeadingId: 'h2',
      isScrollLocked: true
    })
    expect(dom.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'smooth' })
    expect(dom.headings.get('h2')!.el.scrollIntoView).not.toHaveBeenCalled()

    // Lazy media expands above h2 before scroll settles -> instant correction fires once idle.
    dom.shiftHeadingDocY('h2', 520)
    jest.advanceTimersByTime(150)

    expect(dom.scrollTo).toHaveBeenLastCalledWith({ top: 520, behavior: 'instant' })
    expect(dom.getScrollTop()).toBe(520)
    expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(true)
    expect(onSettled).not.toHaveBeenCalled()

    // Next idle check sees offset within tolerance -> settles and releases spy lock once.
    jest.advanceTimersByTime(150)
    expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })

  it('hands over lock without dipping on locked->locked supersede, finishes on unlocked without callback, and prevents lock leaks on locked->unlocked with callback', () => {
    mountPadDom()
    const cb1 = jest.fn()
    const cb2 = jest.fn()
    const cb3 = jest.fn()
    const lockHistory: boolean[] = []
    const unsub = useFocusedHeadingStore.subscribe((s) => lockHistory.push(s.isScrollLocked))

    try {
      // 1. Locked -> Locked: cancel(preserveLock = true) keeps lock continuously true and suppresses cb1.
      scrollToHeading('h1', { lockSpy: true, onSettled: cb1 })
      scrollToHeading('h2', { lockSpy: true, onSettled: cb2 })

      expect(lockHistory).toEqual([true, true])
      expect(useFocusedHeadingStore.getState().focusedHeadingId).toBe('h2')
      expect(cb1).not.toHaveBeenCalled()

      // 2. Locked -> Unlocked (no callback): activeLanding.finish() releases lock and runs cb2 immediately.
      scrollToHeading('h3', { lockSpy: false })
      expect(cb2).toHaveBeenCalledTimes(1)
      expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)

      // 3. Locked -> Unlocked WITH callback: activeLanding.cancel(false) cancels prior callback AND releases lock (no leak).
      const cbPrev = jest.fn()
      scrollToHeading('h1', { lockSpy: true, onSettled: cbPrev })
      expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(true)

      scrollToHeading('h2', { lockSpy: false, onSettled: cb3 })
      expect(cbPrev).not.toHaveBeenCalled()
      expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)

      jest.advanceTimersByTime(150)
      expect(cb3).toHaveBeenCalledTimes(1)
    } finally {
      unsub()
    }
  })

  it('aborts landing immediately on reader input and enforces the 3000ms hard cap', () => {
    const dom = mountPadDom()

    // Reader input capture aborts landing and releases lock once.
    const onReaderAbort = jest.fn()
    scrollToHeading('h2', { lockSpy: true, onSettled: onReaderAbort })
    window.dispatchEvent(new Event('pointerdown'))

    expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)
    expect(onReaderAbort).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(3500)
    expect(onReaderAbort).toHaveBeenCalledTimes(1)

    // Continuous scroll events keep resetting the 150ms idle timer until the 3000ms cap fires.
    const onCap = jest.fn()
    scrollToHeading('h3', { lockSpy: true, onSettled: onCap })
    for (let elapsed = 0; elapsed < 2900; elapsed += 100) {
      jest.advanceTimersByTime(100)
      dom.wrapper.dispatchEvent(new Event('scroll'))
    }
    expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(true)
    expect(onCap).not.toHaveBeenCalled()

    jest.advanceTimersByTime(100)
    expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)
    expect(onCap).toHaveBeenCalledTimes(1)
  })

  it('routes mobile pad scrolls through scrollElementInMobilePadEditor and releases cleanly on missing headings', () => {
    const dom = mountPadDom({ mobile: true })
    const onSettled = jest.fn()

    scrollToHeading('h2', { lockSpy: true, onSettled })
    // Mobile helper aligns to padY = 12px below wrapper top.
    expect(dom.scrollTo).toHaveBeenCalledWith({ top: 388, behavior: 'smooth' })
    expect(dom.headings.get('h2')!.el.scrollIntoView).not.toHaveBeenCalled()

    // Missing heading cancels prior landing, releases lock, keeps focusedHeadingId, and settles once.
    const onMissing = jest.fn()
    scrollToHeading('missing-id', { lockSpy: true, onSettled: onMissing })
    expect(useFocusedHeadingStore.getState()).toMatchObject({
      focusedHeadingId: 'h2',
      isScrollLocked: false
    })
    expect(onSettled).not.toHaveBeenCalled()
    expect(onMissing).toHaveBeenCalledTimes(1)
  })

  it('integrates revealHeadingAncestors, revealHeadingSection, and arriveAtHeading with HeadingFold without mutating baseFolded and scopes lookup to editor.view.dom', () => {
    // Mount an unrelated .ProseMirror earlier in DOM to prove scrollToHeading scopes to editor.view.dom.
    const decoyDom = mountPadDom()
    const setItemSpy = jest.spyOn(Storage.prototype, 'setItem')
    const { view, wrapper, getScrollTop } = makeFoldEditor(['h2', 'h3'])
    const editorH3 = view.dom.querySelector('h3[data-toc-id="h3"]')!
    jest
      .spyOn(editorH3, 'getBoundingClientRect')
      .mockImplementation(() => makeRect(100 + 400 - getScrollTop()))

    try {
      // revealHeadingAncestors opens h2 only; h3 remains folded; baseFolded is untouched.
      expect(revealHeadingAncestors('h3')).toBe(true)
      expect([...getFoldedIds(view.state)]).toEqual(['h3'])
      expect([...headingFoldPluginKey.getState(view.state)!.baseFolded].sort()).toEqual([
        'h2',
        'h3'
      ])
      expect(revealHeadingAncestors('h3')).toBe(false)

      // revealHeadingSection opens h3 as well without touching localStorage.
      expect(revealHeadingSection('h3')).toBe(true)
      expect([...getFoldedIds(view.state)]).toEqual([])
      expect(setItemSpy).not.toHaveBeenCalled()

      // Re-fold both, then arriveAtHeading unfolds ancestors + acquires spy lock until settled.
      view.dispatch(toggleFold(view.state.tr, 'h2', { instant: true }))
      view.dispatch(toggleFold(view.state.tr, 'h3', { instant: true }))
      expect([...getFoldedIds(view.state)].sort()).toEqual(['h2', 'h3'])

      arriveAtHeading('h3')
      expect([...getFoldedIds(view.state)]).toEqual(['h3'])
      expect(decoyDom.scrollTo).not.toHaveBeenCalled()
      expect(wrapper.scrollTo).toHaveBeenCalled()
      expect(useFocusedHeadingStore.getState()).toMatchObject({
        focusedHeadingId: 'h3',
        isScrollLocked: true
      })

      jest.advanceTimersByTime(150)
      expect(useFocusedHeadingStore.getState().isScrollLocked).toBe(false)

      // unfoldSelf: true opens h3 itself too.
      arriveAtHeading('h3', { unfoldSelf: true })
      expect([...getFoldedIds(view.state)]).toEqual([])
    } finally {
      view.destroy()
    }
  })
})

describe('transactionRequiresTocRebuild', () => {
  const makeDoc = (...blocks: Array<[level: number, text: string] | string>) =>
    schema.nodeFromJSON({
      type: 'doc',
      content: blocks.map((b, i) =>
        typeof b === 'string'
          ? { type: 'paragraph', content: [{ type: 'text', text: b }] }
          : {
              type: 'heading',
              attrs: { level: b[0], 'toc-id': `h-${i}` },
              content: [{ type: 'text', text: b[1] }]
            }
      )
    })

  const stateFor = (...blocks: Array<[level: number, text: string] | string>) =>
    EditorState.create({
      doc: makeDoc(...blocks),
      plugins: [createHeadingFoldPlugin({ documentId: 'tr-doc', initialFoldedIds: new Set() })]
    })

  it('ignores fold transactions and paragraph-only edits, while catching heading text edits and AttrStep level changes', () => {
    const state = stateFor([2, 'Hello'], 'body')

    expect(transactionRequiresTocRebuild(toggleFold(state.tr, 'h-0', { instant: true }))).toBe(
      false
    )
    expect(transactionRequiresTocRebuild(revealFoldIds(state.tr, ['h-0']))).toBe(false)

    // Typing inside heading (zero-width ReplaceStep from === to).
    expect(transactionRequiresTocRebuild(state.tr.insertText('!', 3))).toBe(true)

    // Typing inside paragraph (h "Hello" is 0..7, p "body" is 7..13).
    expect(transactionRequiresTocRebuild(state.tr.insertText('!', 9))).toBe(false)

    // Changing heading level via setNodeAttribute (AttrStep).
    expect(transactionRequiresTocRebuild(state.tr.setNodeAttribute(0, 'level', 3))).toBe(true)

    // Composed heading edit + fold metadata must still trigger TOC rebuild.
    const composedTr = toggleFold(state.tr.insertText('!', 3), 'h-0', { instant: true })
    expect(transactionRequiresTocRebuild(composedTr)).toBe(true)
  })

  it('tracks multi-step tr.docs[i] positions accurately across earlier insertions and deletions', () => {
    // 1. Step 0 deletes paragraph (0..6), shifting heading to 0..3; Step 1 deletes heading at 0..3.
    const deleteTr = stateFor('aaaa', [2, 'H'], 'bbbb').tr
    deleteTr.delete(0, 6)
    deleteTr.delete(0, 3)
    expect(transactionRequiresTocRebuild(deleteTr)).toBe(true)

    // 2. Step 0 inserts paragraph at 0 (shifting heading to 6..9); Step 1 edits new paragraph at 1..3
    //    (which overlapped the heading in tr.before, NOT in tr.docs[1]).
    const paraEditTr = stateFor([2, 'H'], 'aaaa').tr
    paraEditTr.insert(0, schema.nodes.paragraph.create(null, schema.text('xxxx')))
    paraEditTr.delete(1, 3)
    expect(transactionRequiresTocRebuild(paraEditTr)).toBe(false)

    // 3. Step 0 inserts paragraph at 0 (length 6); Step 1 inserts text inside shifted heading at pos 7.
    const shiftedHeadingTypeTr = stateFor([2, 'H'], 'aaaa').tr
    shiftedHeadingTypeTr.insert(0, schema.nodes.paragraph.create(null, schema.text('xxxx')))
    shiftedHeadingTypeTr.insertText('!', 7)
    expect(transactionRequiresTocRebuild(shiftedHeadingTypeTr)).toBe(true)
  })
})
