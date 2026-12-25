import type { Editor } from '@tiptap/core'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { yUndoPluginKey } from '@tiptap/y-tiptap'
import { useCallback, useSyncExternalStore } from 'react'

const CAN_UNDO = 1
const CAN_REDO = 2

const readUndoRedo = (editor: Editor): number => {
  const manager = yUndoPluginKey.getState(editor.state)?.undoManager
  const undo = manager ? manager.undoStack.length : undoDepth(editor.state)
  const redo = manager ? manager.redoStack.length : redoDepth(editor.state)
  return (undo ? CAN_UNDO : 0) | (redo ? CAN_REDO : 0)
}

/**
 * The pad listens to the Yjs stacks, not to transactions: redo is pushed after the PM
 * transaction, and `clear()` sends none. The `/editor` playground has prosemirror-history.
 */
export function useUndoRedoState(editor: Editor | null): { canUndo: boolean; canRedo: boolean } {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor) return () => {}
      const manager = yUndoPluginKey.getState(editor.state)?.undoManager
      if (!manager) {
        editor.on('transaction', notify)
        return () => {
          editor.off('transaction', notify)
        }
      }
      const events = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const
      events.forEach((name) => manager.on(name, notify))
      return () => events.forEach((name) => manager.off(name, notify))
    },
    [editor]
  )
  const getSnapshot = () => (!editor || editor.isDestroyed ? 0 : readUndoRedo(editor))
  const flags = useSyncExternalStore(subscribe, getSnapshot, () => 0)

  return { canUndo: Boolean(flags & CAN_UNDO), canRedo: Boolean(flags & CAN_REDO) }
}
