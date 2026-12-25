import { useEnableEditor } from '@hooks/useCaretPosition'
import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import type { Editor } from '@tiptap/core'

/**
 * Brings back edit mode and the keyboard at the kept selection, after an editor sheet.
 * Call it inside the tap: iOS raises the keyboard only for a focus made by a gesture.
 */
export function useResumeEditing(editor: Editor) {
  const { enableAndFocus } = useEnableEditor()

  return (): boolean => {
    if (editor.isDestroyed || !canDesktopEditorBeEditable()) return false
    enableAndFocus()
    // Writes the ProseMirror selection to the DOM now, not on the next frame.
    editor.view.focus()
    return true
  }
}
