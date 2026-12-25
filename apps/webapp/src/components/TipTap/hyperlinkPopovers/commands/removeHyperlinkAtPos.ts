import type { Editor } from '@tiptap/core'

import { isPadWriteLocked } from './isPadWriteLocked'
import { type LinkAt, markRangeAt } from './markRangeAt'

/** `expectedHref` guards a stale `nodePos` (see `markRangeAt`). */
export function removeHyperlinkAtPos(
  deps: LinkAt & {
    editor: Editor
    expectedHref: string | undefined
    markName?: string
    focus?: boolean
  }
): boolean {
  const { editor, markName = 'hyperlink', focus = false } = deps
  if (editor.isDestroyed || isPadWriteLocked(editor)) return false
  const range = markRangeAt(editor, { ...deps, markName })
  if (!range) return false
  // Mobile refocus is owned by store `close({ refocus })`; desktop passes `focus: true`.
  const chain = focus ? editor.chain().focus() : editor.chain()
  return chain.setTextSelection(range).unsetHyperlink().run()
}
