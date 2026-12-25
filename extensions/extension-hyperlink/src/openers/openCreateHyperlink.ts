import { hideTooltip } from '@docs.plus/floating-tooltip'
import type { Editor } from '@tiptap/core'

import { HYPERLINK_MARK_NAME, OFFSCREEN_COORD_PX } from '../constants'
import { createPopover, getDefaultController } from '../floating-popover'
import type { CreateHyperlinkOptions, HyperlinkAttributes } from '../hyperlink'
import { getHyperlinkOptions, openerFactory } from './getHyperlinkOptions'
import { setActivePopoverOwner } from './popoverOwnership'

const INPUT_FOCUS_DELAY_MS = 100

/**
 * Open the create-hyperlink popover anchored to the current selection.
 * Returns `false` when the host opted out (factory returned `null`).
 */
export function openCreateHyperlink(
  editor: Editor,
  attributes: Partial<HyperlinkAttributes> = {}
): boolean {
  const options = getHyperlinkOptions(editor, 'openCreateHyperlink')
  const factory = openerFactory(editor, 'createHyperlink', 'openCreateHyperlink')

  const popoverOptions: CreateHyperlinkOptions = {
    editor,
    validate: options.validate,
    extensionName: HYPERLINK_MARK_NAME,
    attributes
  }

  const content = factory?.(popoverOptions)
  if (!content) return false

  const { from, to } = editor.state.selection

  // Deferred input focus, owned by the popover lifecycle. `onShow` arms the timer
  // and `onHide` clears it, so the timer can never fire `focus()` on a detached
  // node. `onHide` fires on every teardown path: outside-click, Escape, editor destroy.
  let focusTimer: ReturnType<typeof setTimeout> | null = null

  // `popover` is forward-referenced inside the coords callback so the
  // stale-anchor guard below can call `popover.hide()` once the
  // controller has handed it back to us.
  const popover = createPopover({
    coordinates: {
      getBoundingClientRect: () => {
        // Remote collab ops (Yjs) can shrink the doc and make `from`/`to`
        // out-of-range. Then `coordsAtPos` throws, so dismiss (microtask-deferred;
        // the off-screen rect bridges the gap until teardown).
        try {
          const start = editor.view.coordsAtPos(from)
          const end = editor.view.coordsAtPos(to)
          // Wrapped multi-line selections can put `end` left of `start`;
          // clamp so the virtual rect never has negative width.
          return {
            x: Math.min(start.left, end.left),
            y: start.top,
            // A zero-width caret on the edge of a scroll box reads as hidden, so keep 1px.
            width: Math.max(1, Math.abs(end.left - start.left)),
            height: end.bottom - start.top
          }
        } catch {
          queueMicrotask(() => popover.hide())
          return { x: OFFSCREEN_COORD_PX, y: OFFSCREEN_COORD_PX, width: 0, height: 0 }
        }
      },
      contextElement: editor.view.dom
    },
    content,
    placement: 'bottom',
    showArrow: true,
    role: 'dialog',
    ariaLabel: 'Add link',
    onShow: () => {
      const input = content.querySelector('input')
      if (input) focusTimer = setTimeout(() => input.focus(), INPUT_FOCUS_DELAY_MS)
    },
    onHide: () => {
      if (focusTimer != null) {
        clearTimeout(focusTimer)
        focusTimer = null
      }
      // BYO content can attach tooltips; the surface must not strand one.
      hideTooltip()
    }
  })

  getDefaultController().adopt(popover, 'create', {
    element: popover.element,
    referenceElement: null
  })
  setActivePopoverOwner(editor, popover)
  popover.show()
  return true
}
