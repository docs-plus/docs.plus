import { Plugin, type PluginKey } from '@tiptap/pm/state'
import { DecorationSet, type EditorProps } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

/**
 * Read-only history decoration plugin driven by transaction metadata.
 * Resets to `DecorationSet.empty` on `tr.docChanged` so a version switch never
 * repaints stale positions onto a new document.
 */
export function createMetaDecorationPlugin(
  key: PluginKey<DecorationSet>,
  extraProps?: Omit<EditorProps, 'decorations'>
): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, value) {
        if (tr.docChanged) return DecorationSet.empty
        const next: DecorationSet | undefined = tr.getMeta(key)
        return next === undefined ? value : next
      }
    },
    props: {
      ...extraProps,
      decorations: (state) => key.getState(state) ?? DecorationSet.empty
    }
  })
}

export function dispatchDecorationSet(
  editor: Editor,
  key: PluginKey<DecorationSet>,
  next: DecorationSet
): void {
  if (key.getState(editor.state) === next) return
  editor.view.dispatch(editor.state.tr.setMeta(key, next))
}
