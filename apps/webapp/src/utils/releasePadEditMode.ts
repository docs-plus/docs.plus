import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'

const KEYBOARD_DISMISS_DELAY_MS = 50

/**
 * Dismisses the mobile soft keyboard by collapsing the selection and blurring both any
 * focused descendant (e.g. a tapped `<a>`) and the ProseMirror host after ProseMirror's
 * same-tick selection work settles.
 */
export function dismissSoftKeyboard(editor: Editor): void {
  const { to } = editor.state.selection
  editor.chain().setTextSelection(to).run()

  setTimeout(() => {
    if (editor.isDestroyed) return
    const active = document.activeElement as HTMLElement | null
    if (active && editor.view.dom.contains(active) && active !== editor.view.dom) {
      active.blur()
    }
    editor.view.dom.blur()
  }, KEYBOARD_DISMISS_DELAY_MS)
}

/** Release pad edit mode; the blur is what dismisses the iOS soft keyboard. */
export function releasePadEditMode(): void {
  const { settings, setWorkspaceEditorSetting } = useStore.getState()
  const editor = settings.editor.instance
  if (!editor) return
  setWorkspaceEditorSetting('isEditable', false)
  editor.setEditable(false)
  editor.view.dom.blur()
}

/** Sheet-open variant: only acts when the keyboard is up, avoiding a redundant blur. */
export function exitDocEditModeForSheet(): void {
  if (!useStore.getState().isKeyboardOpen) return
  releasePadEditMode()
}
