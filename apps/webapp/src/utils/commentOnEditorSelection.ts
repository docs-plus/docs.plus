import { buildTextCommentAnchor, buildTextCommentAnchorFromEditor } from '@services/commentAnchor'
import { headingChat } from '@services/headingChat'
import type { Editor } from '@tiptap/core'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { logger } from '@utils/logger'

/** Collapse ProseMirror selection and, on read-only pads, the native DOM range inside `view.dom`. */
export function collapseEditorSelection(editor: Editor): void {
  const { selection } = editor.state
  if (!selection.empty) {
    editor.commands.setTextSelection(selection.to)
  }
  if (editor.isEditable) return

  // ProseMirror skips DOM selection sync on non-editable pads when focus sits outside `view.dom`.
  const domSelection = editor.view.dom.ownerDocument.defaultView?.getSelection()
  if (!domSelection || domSelection.isCollapsed || domSelection.rangeCount === 0) return
  if (editor.view.dom.contains(domSelection.getRangeAt(0).startContainer)) {
    domSelection.collapseToEnd()
  }
}

/** Open heading chat in comment mode for the current editor selection. */
export function commentOnEditorSelection(
  editor: Editor,
  options?: { headingId?: string; scroll?: boolean }
): void {
  if (!canCommentInDocument()) return

  const { selection } = editor.state
  if (selection.empty) return

  const anchor = options?.headingId
    ? buildTextCommentAnchor(
        options.headingId,
        editor.state.doc.textBetween(selection.from, selection.to, '\n')
      )
    : buildTextCommentAnchorFromEditor(editor)

  if (!anchor) {
    logger.error('[commentOnEditorSelection]: No headingId found')
    return
  }

  headingChat.open({ kind: 'comment', anchor })
  collapseEditorSelection(editor)

  if (options?.scroll) {
    editor.commands.scrollIntoView()
  }
}
