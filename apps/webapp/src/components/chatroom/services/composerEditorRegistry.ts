import type { Editor } from '@tiptap/core'

type RegisteredComposer = {
  editor: Editor
  flushDraft?: () => void
}

const registry = new Map<string, RegisteredComposer>()

/**
 * Per-window TipTap composer editor registry (outside Zustand so Immer never wraps
 * ProseMirror/TipTap instances and multiple open desktop windows never collide).
 */
export const composerEditorRegistry = {
  register(windowId: string, editor: Editor, flushDraft?: () => void): void {
    registry.set(windowId, { editor, flushDraft })
  },

  unregister(windowId: string, editor?: Editor): void {
    const entry = registry.get(windowId)
    if (!entry) return
    if (editor && entry.editor !== editor) return
    registry.delete(windowId)
  },

  get(windowId: string): Editor | null {
    const entry = registry.get(windowId)
    if (!entry || entry.editor.isDestroyed) return null
    return entry.editor
  },

  focus(windowId: string, position?: 'start' | 'end'): boolean {
    const editor = this.get(windowId)
    if (!editor) return false
    if (position) editor.commands.focus(position)
    else editor.commands.focus()
    return true
  },

  flushDraft(windowId: string): void {
    registry.get(windowId)?.flushDraft?.()
  },

  flushAllDrafts(): void {
    for (const entry of registry.values()) {
      entry.flushDraft?.()
    }
  }
}
