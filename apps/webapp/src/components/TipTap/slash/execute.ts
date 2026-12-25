import type { Editor, Range } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { yUndoPluginKey } from '@tiptap/y-tiptap'

import { readActiveMarksAt } from '../extensions/boundedInlineMarks'
import { retireSlashHint } from '../placeholders/buildBreadcrumbPlaceholder'
import { isPrecededBySpace, isSlashEditorEditable, readSlashContext } from './context'
import { recordRecentSlashItem } from './ranking'
import type { SlashContext, SlashItem } from './types'

function shouldTrimLeadingSpace(
  state: EditorState,
  range: Range,
  item: SlashItem,
  context: SlashContext
): boolean {
  if (context.isEmptyBlock || context.caretPosition !== 'end') return false
  if (item.inline) return false
  return isPrecededBySpace(state, range.from)
}

function stopUndoCapture(editor: Pick<Editor, 'state' | 'isDestroyed'>): void {
  if (editor.isDestroyed) return
  yUndoPluginKey.getState(editor.state)?.undoManager.stopCapturing()
}

/**
 * Deletes the `/query` range (plus 1 trigger space at block end for block transforms/inserts)
 * and runs `item.run(editor, context)` inside one Yjs undo step: closes capture before
 * `deleteRange` and in `finally` after `item.run` — never between — so a single `Mod-z`
 * restores the `/query` text. Safe no-op on non-Yjs, out-of-bounds, or destroyed editors.
 */
export function executeSlashItem(editor: Editor, range: Range, item: SlashItem): boolean {
  if (!isSlashEditorEditable(editor)) return false

  const docSize = editor.state.doc.content.size
  if (
    !Number.isInteger(range.from) ||
    !Number.isInteger(range.to) ||
    range.from < 0 ||
    range.to < range.from ||
    range.to > docSize
  ) {
    return false
  }

  const validRange: Range = { from: range.from, to: range.to }
  const context = readSlashContext(editor, validRange)
  const deleteFrom = shouldTrimLeadingSpace(editor.state, validRange, item, context)
    ? validRange.from - 1
    : validRange.from
  // Preserve live caret marks across `deleteRange` + `setTextSelection` for inline picks so
  // chained `/redbg` -> `/blue` keeps both marks and post-Escape `/today` or `/blue` never
  // resurrects an exited mark from `nodeBefore`.
  const preservedMarks = item.inline ? readActiveMarksAt(editor.state, validRange.to) : null

  // Before the edit, so the placeholder that this pick draws already drops the hint.
  retireSlashHint()
  stopUndoCapture(editor)
  try {
    const deleteChain = editor
      .chain()
      .focus()
      .deleteRange({ from: deleteFrom, to: validRange.to })
      .setTextSelection(deleteFrom)
    if (preservedMarks !== null) {
      deleteChain.command(({ tr }) => {
        tr.setStoredMarks(preservedMarks)
        return true
      })
    }
    deleteChain.run()
    item.run(editor, context)
  } finally {
    stopUndoCapture(editor)
  }
  recordRecentSlashItem(item.id)
  return true
}
