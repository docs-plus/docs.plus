import { hideTooltip } from '@docs.plus/floating-tooltip'

import { OFFSCREEN_COORD_PX } from '../constants'
import { createPopover, getDefaultController } from '../floating-popover'
import type { EditHyperlinkOptions } from '../hyperlink'
import { openerFactory } from './getHyperlinkOptions'
import { findLiveEquivalentAnchor } from './liveAnchor'
import { setActivePopoverOwner } from './popoverOwnership'

/**
 * Open the edit popover anchored to a hyperlink. The prebuilt popover's
 * Back button closes over `opts`, so no extra wiring is needed to
 * return to the preview.
 */
export function openEditHyperlink(opts: EditHyperlinkOptions): void {
  const { editor } = opts
  const content = openerFactory(editor, 'editHyperlink', 'openEditHyperlink')?.(opts)
  if (!content) return
  let referenceLink = findLiveEquivalentAnchor(editor, opts.link, opts.nodePos) ?? opts.link
  let lastRect = { x: OFFSCREEN_COORD_PX, y: OFFSCREEN_COORD_PX, width: 0, height: 0 }
  let hideQueued = false
  function follow(): HTMLAnchorElement | null {
    const live = findLiveEquivalentAnchor(editor, referenceLink, opts.nodePos)
    if (live) referenceLink = live
    return live
  }
  const popover = createPopover({
    coordinates: {
      getBoundingClientRect: () => {
        const live = follow()
        if (live) {
          const rect = live.getBoundingClientRect()
          lastRect = { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
        } else if (!hideQueued && !popover.element.contains(document.activeElement)) {
          // A form in use stays open, so the user keeps what they typed.
          hideQueued = true
          queueMicrotask(() => popover.hide())
        }
        return lastRect
      },
      contextElement: editor.view.dom
    },
    content,
    placement: 'bottom',
    showArrow: true,
    role: 'dialog',
    ariaLabel: 'Edit link',
    // No prebuilt icon buttons here, but BYO content can attach tooltips —
    // the orphan guard is a property of the surface, not of its content.
    onHide: () => {
      editor.off('update', follow)
      hideTooltip()
    }
  })
  // Each change needs its own lookup: two unseen co-editor changes can lose the link.
  editor.on('update', follow)
  getDefaultController().adopt(popover, 'edit', {
    element: popover.element,
    referenceElement: null
  })
  setActivePopoverOwner(editor, popover)
  popover.show()
}
