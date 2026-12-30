import { type OverlayLayer, overlayRegistry } from '@services/overlayRegistry'
import { type Editor, Extension } from '@tiptap/core'
import type { Mark } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'

import {
  clearActiveBoundedMarks,
  clearBoundedStoredMarks,
  readActiveBoundedMarks
} from './boundedInlineMarks'

function canExitBoundedMark(editor: Editor, blockingLayers: readonly OverlayLayer[]): boolean {
  if (!editor.isEditable || !editor.state.selection.empty) return false
  return !(overlayRegistry.hasActiveModal() || overlayRegistry.hasLayer(...blockingLayers))
}

function isAtRightExitBoundary(state: EditorState, activeMarks: readonly Mark[]): boolean {
  const { $from } = state.selection

  // 1. End of any textblock (including non-last paragraphs, headings, empty blocks, and list items).
  if ($from.parentOffset === $from.parent.content.size) return true

  // 2. Right edge before plain text or a node lacking at least one active bounded mark
  //    (also covers armed storedMarks positioned before plain text).
  const { nodeAfter } = $from
  if (nodeAfter && activeMarks.some((active) => !active.isInSet(nodeAfter.marks))) {
    return true
  }

  return false
}

/**
 * Priority 105: an open slash menu (200) takes Escape first, and this runs before the
 * keymaps of the marks it exits (101 to 104).
 */
export const InlineMarkExit = Extension.create({
  name: 'inlineMarkExit',
  priority: 105,

  addKeyboardShortcuts() {
    return {
      Escape: () => {
        if (!canExitBoundedMark(this.editor, ['menu', 'popover', 'passive'])) return false
        return clearActiveBoundedMarks(this.editor)
      },

      ArrowRight: () => {
        if (!canExitBoundedMark(this.editor, ['menu'])) return false
        const { state } = this.editor
        const activeMarks = readActiveBoundedMarks(state)
        if (activeMarks.length === 0) return false
        if (!isAtRightExitBoundary(state, activeMarks)) return false
        return clearActiveBoundedMarks(this.editor, { marks: activeMarks })
      },

      ArrowLeft: () => {
        if (!canExitBoundedMark(this.editor, ['menu'])) return false
        if (this.editor.state.selection.$from.parentOffset !== 0) return false
        return clearActiveBoundedMarks(this.editor)
      }
    }
  },

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('inlineMarkExit'),
        appendTransaction(transactions, oldState, newState) {
          if (!editor.isEditable) return null
          if (!transactions.some((tr) => tr.docChanged)) return null
          if (!newState.selection.empty) return null

          const { $from: $newFrom } = newState.selection
          const { $from: $oldFrom } = oldState.selection
          if ($newFrom.depth === 0 || $oldFrom.depth === 0) return null
          if ($newFrom.parentOffset !== 0 || $newFrom.parent.content.size !== 0) return null

          // Left bias keeps the mapped start on the old block after a split, so only a new block
          // passes. Same-block edits and remote inserts above leave the two starts equal.
          let mappedOldStart = $oldFrom.start()
          for (const tr of transactions) {
            mappedOldStart = tr.mapping.map(mappedOldStart, -1)
          }
          if ($newFrom.start() <= mappedOldStart) return null

          const activeMarks = readActiveBoundedMarks(newState)
          if (activeMarks.length === 0) return null

          const tr = newState.tr
          clearBoundedStoredMarks(tr, activeMarks)
          return tr
        }
      })
    ]
  }
})
