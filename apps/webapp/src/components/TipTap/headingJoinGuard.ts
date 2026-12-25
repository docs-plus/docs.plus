import { type Editor, Extension } from '@tiptap/core'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { type EditorState, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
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

/** True when the guard took the delete, so the default one must not run. */
function guardForward({ state, view }: Editor) {
  const { doc, selection } = state
  const { $from } = selection
  const line = $from.parent
  if (!selection.empty || !line.isTextblock || $from.parentOffset < line.content.size) return false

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

/**
 * A WebKit word delete can take a mark or a space together with the line break. Beside a
 * heading it then stops at the line edge, as Chromium does.
 */
function keepInLine({ state, view }: Editor, range: StaticRange, forward: boolean) {
  const { $from, empty } = state.selection
  const edge = forward ? $from.end() : $from.start()
  // With nothing on this side of the caret, the delete is a plain join.
  if (!empty || $from.pos === edge) return false
  const reach = forward
    ? view.posAtDOM(range.endContainer, range.endOffset)
    : view.posAtDOM(range.startContainer, range.startOffset)
  if (forward ? reach <= edge : reach >= edge) return false

  const heading = forward ? lineBeside(state.doc.resolve($from.after()), 1)?.node : $from.parent
  if (!heading || !isFullHeading(heading)) return false

  const rest = state.tr.delete(Math.min($from.pos, edge), Math.max($from.pos, edge))
  view.dispatch(rest.scrollIntoView())
  return true
}

const NATIVE_DELETE = /^delete(?:Content|Word|SoftLine|HardLine)(Backward|Forward)$/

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

      const $before = doc.resolve($from.before())
      const above = lineBeside($before, -1)
      if (!above) {
        // A quote or list item that ends in a divider or table would take the heading in.
        const node = $before.nodeBefore
        return Boolean(node && !node.isLeaf && node.type.spec.tableRole !== 'table')
      }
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

    return joinKeys(backward, () => guardForward(this.editor))
  },

  addProseMirrorPlugins() {
    const { editor } = this
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            // `Ctrl-k`, `Shift-Delete` and word deletes change the DOM with no key binding.
            beforeinput: (_view, event) => {
              const direction = NATIVE_DELETE.exec(event.inputType)?.[1]
              if (!direction || !event.cancelable) return false
              const forward = direction === 'Forward'
              // ProseMirror reads a pure backward join as `Backspace`, so only forward needs it.
              const [range] = event.getTargetRanges?.() ?? []
              const taken =
                (forward && guardForward(editor)) || (range && keepInLine(editor, range, forward))
              if (!taken) return false
              event.preventDefault()
              return true
            }
          }
        }
      })
    ]
  }
})
