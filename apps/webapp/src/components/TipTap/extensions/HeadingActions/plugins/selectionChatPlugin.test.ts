import { overlayRegistry } from '@services/overlayRegistry'
import { padOverlays } from '@services/padOverlays'
import { useStore } from '@stores'
import type { Editor, EditorView } from '@types'

import { createSelectionChatPlugin, hasActiveSelectionInView } from './selectionChatPlugin'

const makeView = (dom: HTMLElement, opts: { editable: boolean; hasFocus: boolean }) => ({
  dom,
  editable: opts.editable,
  hasFocus: () => opts.hasFocus
})

const makePluginView = (
  dom: HTMLElement,
  opts: { editable: boolean; hasFocus: boolean; selectedText?: string }
): EditorView => {
  const selectedText = opts.selectedText ?? 'Selected text'
  return {
    dom,
    editable: opts.editable,
    hasFocus: () => opts.hasFocus,
    coordsAtPos: () => ({ top: 100, bottom: 120, left: 0, right: 0 }),
    state: {
      selection: {
        from: 1,
        to: selectedText.length > 0 ? 1 + selectedText.length : 1,
        empty: selectedText.length === 0,
        $anchor: { parent: { type: { name: 'paragraph' } } }
      },
      doc: {
        textBetween: () => selectedText
      }
    }
  } as unknown as EditorView
}

describe('hasActiveSelectionInView', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.innerHTML = ''
  })

  it('delegates to view.hasFocus() when the editor is editable', () => {
    const dom = document.createElement('div')
    document.body.appendChild(dom)

    expect(hasActiveSelectionInView(makeView(dom, { editable: true, hasFocus: true }))).toBe(true)
    expect(hasActiveSelectionInView(makeView(dom, { editable: true, hasFocus: false }))).toBe(false)
  })

  it('returns true for a non-collapsed DOM range inside a non-editable view even without focus', () => {
    const dom = document.createElement('div')
    const p = document.createElement('p')
    p.textContent = 'Read-only pad text'
    dom.appendChild(p)
    document.body.appendChild(dom)

    const range = document.createRange()
    range.setStart(p.firstChild!, 0)
    range.setEnd(p.firstChild!, 9)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    expect(hasActiveSelectionInView(makeView(dom, { editable: false, hasFocus: false }))).toBe(true)
  })

  it('returns false when a non-editable view selection is collapsed or extends outside view.dom', () => {
    const dom = document.createElement('div')
    const p = document.createElement('p')
    p.textContent = 'Inside'
    dom.appendChild(p)

    const outside = document.createElement('p')
    outside.textContent = 'Outside'
    document.body.append(dom, outside)

    const view = makeView(dom, { editable: false, hasFocus: false })
    const selection = window.getSelection()!

    // Collapsed range inside view.dom
    const collapsed = document.createRange()
    collapsed.setStart(p.firstChild!, 2)
    collapsed.collapse(true)
    selection.removeAllRanges()
    selection.addRange(collapsed)
    expect(hasActiveSelectionInView(view)).toBe(false)

    // Non-collapsed range crossing outside view.dom
    const crossing = document.createRange()
    crossing.setStart(p.firstChild!, 0)
    crossing.setEnd(outside.firstChild!, 4)
    selection.removeAllRanges()
    selection.addRange(crossing)
    expect(hasActiveSelectionInView(view)).toBe(false)

    // Non-collapsed range wholly outside view.dom
    const external = document.createRange()
    external.setStart(outside.firstChild!, 0)
    external.setEnd(outside.firstChild!, 7)
    selection.removeAllRanges()
    selection.addRange(external)
    expect(hasActiveSelectionInView(view)).toBe(false)
  })
})

describe('createSelectionChatPlugin overlayRegistry integration', () => {
  const initialSettings = useStore.getState().settings

  const mountEditorDom = () => {
    const wrapper = document.createElement('div')
    wrapper.className = 'tiptap__editor'
    const dom = document.createElement('div')
    const p = document.createElement('p')
    p.textContent = 'Selected text'
    dom.appendChild(p)
    wrapper.appendChild(dom)
    document.body.appendChild(wrapper)
    return { wrapper, dom, p }
  }

  beforeEach(() => {
    useStore.setState({ settings: initialSettings })
  })

  afterEach(() => {
    window.getSelection()?.removeAllRanges()
    document.body.innerHTML = ''
    useStore.setState({ settings: initialSettings })
  })

  it('registers as a passive overlay only while mounted and unregisters on dismissLayer, dismissTransient, and destroy', () => {
    const { wrapper, dom } = mountEditorDom()
    const view = makePluginView(dom, { editable: true, hasFocus: true })
    const plugin = createSelectionChatPlugin({} as Editor)
    const instance = plugin.spec.view!(view)

    try {
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()

      instance.update!(view, view.state)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(true)
      expect(padOverlays.canRun('chat-layout')).toBe(true)

      overlayRegistry.dismissLayer('passive')
      expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(false)

      instance.update!(view, view.state)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(true)

      padOverlays.dismissTransient()
      expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(false)

      instance.update!(view, view.state)
      expect(overlayRegistry.hasLayer('passive')).toBe(true)
    } finally {
      instance.destroy!()
    }

    expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()
    expect(overlayRegistry.hasLayer('passive')).toBe(false)
  })

  it('dismisses on first Escape so Full Read Escape never deadlocks, then allows exit on second Escape', () => {
    useStore.getState().setWorkspaceSetting('fullRead', true)
    const { wrapper, dom, p } = mountEditorDom()

    const range = document.createRange()
    range.setStart(p.firstChild!, 0)
    range.setEnd(p.firstChild!, 8)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    const view = makePluginView(dom, { editable: false, hasFocus: false })
    const plugin = createSelectionChatPlugin({} as Editor)
    const instance = plugin.spec.view!(view)

    const onFullReadExit = jest.fn()
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (!padOverlays.canRun('full-read-exit')) return
      onFullReadExit()
    }
    window.addEventListener('keydown', onWindowKeyDown)

    try {
      instance.update!(view, view.state)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()
      expect(padOverlays.canRun('full-read-exit')).toBe(false)

      // 1st Escape dismisses only the selection dock; Full Read stays active.
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
      expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
      expect(padOverlays.canRun('full-read-exit')).toBe(true)
      expect(onFullReadExit).not.toHaveBeenCalled()

      // 2nd Escape exits Full Read cleanly.
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
      expect(onFullReadExit).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
      instance.destroy!()
    }
  })

  it('yields Escape to active modal, menu, or popover layers without preventing default or hiding the dock', () => {
    const { wrapper, dom, p } = mountEditorDom()

    const range = document.createRange()
    range.setStart(p.firstChild!, 0)
    range.setEnd(p.firstChild!, 8)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    const view = makePluginView(dom, { editable: false, hasFocus: false })
    const plugin = createSelectionChatPlugin({} as Editor)
    const instance = plugin.spec.view!(view)

    const unregModal = overlayRegistry.register({ layer: 'modal' })
    const unregPopover = overlayRegistry.register({ layer: 'popover' })

    try {
      instance.update!(view, view.state)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()

      // With modal open, Escape yields (not defaultPrevented, dock stays mounted).
      const modalEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      })
      document.body.dispatchEvent(modalEsc)
      expect(modalEsc.defaultPrevented).toBe(false)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()
      unregModal()

      // With popover open, Escape still yields.
      const popoverEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      })
      document.body.dispatchEvent(popoverEsc)
      expect(popoverEsc.defaultPrevented).toBe(false)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).not.toBeNull()
      unregPopover()

      // Once higher layers close, Escape dismisses the dock cleanly.
      const dockEsc = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      })
      document.body.dispatchEvent(dockEsc)
      expect(dockEsc.defaultPrevented).toBe(true)
      expect(wrapper.querySelector('.ha-selection-comment-dock')).toBeNull()
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
    } finally {
      unregModal()
      unregPopover()
      instance.destroy!()
    }
  })

  it('blurs a focused dock before removing so Chromium re-entrant blur listeners never throw NotFoundError', () => {
    const { wrapper, dom } = mountEditorDom()
    const view = makePluginView(dom, { editable: true, hasFocus: true })
    const plugin = createSelectionChatPlugin({} as Editor)
    const instance = plugin.spec.view!(view)

    try {
      instance.update!(view, view.state)
      const dock = wrapper.querySelector<HTMLButtonElement>('.ha-selection-comment-dock')!
      expect(dock).not.toBeNull()
      dock.focus()
      expect(document.activeElement).toBe(dock)

      // Simulate Chromium: calling `Element.remove()` on a focused node synchronously dispatches
      // `blur`, and throws `NotFoundError` if a blur listener detaches the node mid-remove.
      const nativeRemove = Element.prototype.remove
      dock.addEventListener('blur', () => {
        nativeRemove.call(dock)
      })
      dock.remove = function simulatedChromiumRemove() {
        if (document.activeElement === this) {
          this.blur()
          if (!this.parentNode) {
            throw new DOMException(
              'The node to be removed is no longer a child of this node.',
              'NotFoundError'
            )
          }
        }
        nativeRemove.call(this)
      }

      expect(() => padOverlays.dismissTransient()).not.toThrow()
      expect(dock.isConnected).toBe(false)
      expect(overlayRegistry.hasLayer('passive')).toBe(false)
    } finally {
      instance.destroy!()
    }
  })
})
