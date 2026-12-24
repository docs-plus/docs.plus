import { Extension } from '@tiptap/core'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { type EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import { TIPTAP_NODES } from '@types'

import { foldedSectionsAt, getFoldedIds } from './extensions/heading-fold'
import { joinKeys } from './joinKeys'

type Direction = -1 | 1
interface Line {
  pos: number
  node: PMNode
}

const isFullHeading = (node: PMNode) =>
  node.type.name === TIPTAP_NODES.HEADING_TYPE && node.content.size > 0

const isHidden = (state: EditorState, pos: number) =>
  foldedSectionsAt(state.doc, pos, getFoldedIds(state)).length > 0

/** The text line beside a block boundary. Null when a table, a divider or media is between. */
function lineBeside($boundary: ResolvedPos, dir: Direction): Line | null {
  const { doc } = $boundary
  let $pos = $boundary
  let node = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter
  while (!node) {
    if ($pos.depth === 0 || $pos.parent.type.spec.isolating) return null
    $pos = doc.resolve(dir < 0 ? $pos.before() : $pos.after())
    node = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter
  }

  let edge = $pos.pos
  while (!node.isTextblock) {
    const child: PMNode | null = dir < 0 ? node.lastChild : node.firstChild
    if (!child || node.type.spec.tableRole === 'table') return null
    node = child
    edge += dir
  }
  return { pos: dir < 0 ? edge - node.nodeSize : edge, node }
}

/** Deletes an empty line and each wrapper that holds nothing else. */
function deleteEmptyLine(tr: Transaction, { pos, node }: Line) {
  let from = pos
  let to = pos + node.nodeSize
  let $pos = tr.doc.resolve(pos)
  while ($pos.depth > 0 && $pos.parent.childCount === 1 && !$pos.parent.type.spec.isolating) {
    from = $pos.before()
    to = $pos.after()
    $pos = tr.doc.resolve(from)
  }
  return tr.delete(from, to)
}

/**
 * The line above sets the type of a joined block, so a join turns a heading into that line.
 * The heading then loses its section and its chat. Priority 102 runs before the list keys.
 */
export const HeadingJoinGuard = Extension.create({
  name: 'headingJoinGuard',
  priority: 102,

  addKeyboardShortcuts() {
    const backward = () => {
      const { state, view } = this.editor
      const { doc, selection } = state
      const { $from } = selection
      if (!selection.empty || !isFullHeading($from.parent) || $from.parentOffset > 0) return false
      // A heading that starts a quote lifts out of it, so the default key keeps the heading.
      if ($from.depth > 1 && $from.index($from.depth - 1) === 0) return false
      // Backspace right after `## ` must still give the typed text back.
      if (this.editor.can().undoInputRule()) return false

      const above = lineBeside(doc.resolve($from.before()), -1)
      if (!above) return false
      // Never move the caret into a folded or filtered section.
      if (isHidden(state, above.pos)) return true

      // Position 0 is the Title, which stays even when it is empty.
      const tr =
        !above.node.content.size && above.pos > 0
          ? deleteEmptyLine(state.tr, above)
          : state.tr.setSelection(TextSelection.create(doc, above.pos + above.node.nodeSize - 1))
      view.dispatch(tr.scrollIntoView())
      return true
    }

    const forward = () => {
      const { state, view } = this.editor
      const { doc, selection } = state
      const { $from } = selection
      const line = $from.parent
      if (!selection.empty || !line.isTextblock || $from.parentOffset < line.content.size) {
        return false
      }

      const below = lineBeside(doc.resolve($from.after()), 1)
      if (!below || !isFullHeading(below.node)) return false

      // A hidden line below means this one is a folded heading, so it must stay.
      if (!line.content.size && $from.before() > 0 && !isHidden(state, below.pos)) {
        const tr = deleteEmptyLine(state.tr, { pos: $from.before(), node: line })
        tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(below.pos) + 1))
        view.dispatch(tr.scrollIntoView())
      }
      return true
    }

    return joinKeys(backward, forward)
  }
})
