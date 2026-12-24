import { type AnyExtension, Extension, isList } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state'

import { ITEMS } from './listItems'

/** A list, an item, or a block that holds a list, such as a quote. */
const takesListWithIt = (node: PMNode, extensions: AnyExtension[]) => {
  const inList = ({ type }: PMNode) => ITEMS.includes(type.name) || isList(type.name, extensions)
  let found = inList(node)
  node.descendants((child) => {
    if (inList(child)) found = true
    return !found
  })
  return found
}

/**
 * Delete or Backspace beside a list can node-select it with no visible outline, and the next key
 * removes it. Such a selection is refused, so the key does nothing. Lines are never joined here:
 * a join moves content, and Yjs cannot move a node, so a peer's typing in it would be lost.
 */
export const ListNodeSelectionGuard = Extension.create({
  name: 'listNodeSelectionGuard',

  addProseMirrorPlugins() {
    const { extensions } = this.editor.extensionManager

    return [
      new Plugin({
        key: new PluginKey('listNodeSelectionGuard'),
        filterTransaction: (tr) => {
          // Only a pure selection change: refusing a document change would split it from Yjs.
          if (tr.docChanged || !tr.selectionSet || !(tr.selection instanceof NodeSelection)) {
            return true
          }
          return !takesListWithIt(tr.selection.node, extensions)
        }
      })
    ]
  }
})
