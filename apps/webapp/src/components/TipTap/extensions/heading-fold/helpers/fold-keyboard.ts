import { type PluginKey, type Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { getTocId } from '../../shared'
import type { HeadingFoldMeta, HeadingFoldState } from '../types'
import { isFoldReducedMotion } from './fold-metrics'
import { foldedSectionsAt } from './folded-sections'

/**
 * Guards editing and caret-navigation boundaries around folded sections:
 * - Enter at the end of a folded heading (or selecting to its end) unfolds cleanly.
 * - Delete at the end of a folded heading and Backspace right after a folded section
 *   never silently merge across hidden blocks.
 * - Arrow keys at textblock edges leap over hidden folded sections (including 1-token leaf blocks).
 */
export function handleFoldBoundaryKeyDown(
  pluginKey: PluginKey<HeadingFoldState>,
  view: EditorView,
  event: KeyboardEvent
): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  const { key } = event
  const pluginState = pluginKey.getState(view.state)
  if (!pluginState || pluginState.foldedIds.size === 0) return false

  const { doc, selection } = view.state
  const { $head } = selection
  if ($head.depth === 0) return false

  if (!event.shiftKey) {
    const parentBlock = $head.node(1)
    const parentTocId =
      parentBlock.type.name === 'heading' ? getTocId(parentBlock.attrs) : undefined
    const isOnFoldedHeading = Boolean(parentTocId && pluginState.foldedIds.has(parentTocId))

    if (
      key === 'Enter' &&
      isOnFoldedHeading &&
      parentTocId &&
      selection.$from.sameParent(selection.$to) &&
      (selection.empty
        ? view.endOfTextblock('forward')
        : selection.$to.parentOffset === parentBlock.content.size)
    ) {
      const { tr } = view.state
      tr.setMeta(pluginKey, {
        type: 'toggle',
        id: parentTocId,
        unfoldOnly: true,
        instant: isFoldReducedMotion(),
        announce: true
      } satisfies HeadingFoldMeta)
      view.dispatch(tr)
      return true
    }

    if (selection.empty) {
      if (key === 'Delete' && isOnFoldedHeading && view.endOfTextblock('forward')) {
        return true
      }

      if (key === 'Backspace' && view.endOfTextblock('backward')) {
        const prevIndex = $head.index(0) - 1
        if (prevIndex >= 0) {
          const prevPos = $head.before(1) - doc.content.child(prevIndex).nodeSize
          if (foldedSectionsAt(doc, prevPos, pluginState.foldedIds).length > 0) return true
        }
      }
    }
  }

  const direction =
    key === 'ArrowDown'
      ? 'down'
      : key === 'ArrowUp'
        ? 'up'
        : key === 'ArrowRight'
          ? 'forward'
          : key === 'ArrowLeft'
            ? 'backward'
            : null
  if (!direction || !view.endOfTextblock(direction)) return false

  const isForward = direction === 'down' || direction === 'forward'
  let targetPos: number
  if (isForward) {
    targetPos = $head.after(1)
    if (targetPos >= doc.content.size) return false
  } else {
    const prevIndex = $head.index(0) - 1
    if (prevIndex < 0) return false
    targetPos = $head.before(1) - doc.content.child(prevIndex).nodeSize
  }

  // Check `targetPos` directly so 1-token leaf blocks (<hr>, media atoms) at section end skip cleanly.
  const [outer] = foldedSectionsAt(doc, targetPos, pluginState.foldedIds)
  if (!outer) return false

  let nextSel: Selection
  if (isForward) {
    if (outer.to >= doc.content.size) return true
    const near = TextSelection.near(doc.resolve(Math.min(outer.to + 1, doc.content.size)), 1)
    nextSel = event.shiftKey ? TextSelection.between(selection.$anchor, near.$head) : near
  } else {
    const near = TextSelection.near(doc.resolve(outer.headingEnd), -1)
    nextSel = event.shiftKey ? TextSelection.between(selection.$anchor, near.$head) : near
  }

  view.dispatch(view.state.tr.setSelection(nextSel).scrollIntoView())
  return true
}
