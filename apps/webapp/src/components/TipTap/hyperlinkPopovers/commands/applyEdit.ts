import type { Editor } from '@tiptap/core'

import type { ApplyHyperlinkArgs, ApplyHyperlinkCommandOpts } from '../types'
import { isPadWriteLocked } from './isPadWriteLocked'
import { type LinkAt, markRangeAt } from './markRangeAt'

type ApplyEditDeps = LinkAt & {
  editor: Editor
  /** Schema mark name; locked by every stored Yjs doc. */
  markName?: string
  /** Guards a stale `nodePos` (see `markRangeAt`). */
  expectedHref: string | undefined
}

/** No text → `editHyperlinkHref` so the rendered link text is not rewritten. */
export function applyEdit(
  deps: ApplyEditDeps,
  { href, text }: ApplyHyperlinkArgs,
  commandOpts?: ApplyHyperlinkCommandOpts
): boolean {
  if (deps.editor.isDestroyed || isPadWriteLocked(deps.editor)) return false
  const markName = deps.markName ?? 'hyperlink'
  const range = markRangeAt(deps.editor, { ...deps, markName })
  if (!range) return false
  const focus = commandOpts?.focus !== false
  const chain = focus ? deps.editor.chain().focus() : deps.editor.chain()
  chain.setTextSelection(range).extendMarkRange(markName)

  if (typeof text === 'string' && text.length > 0) {
    chain.editHyperlink({ newURL: href, newText: text })
  } else {
    chain.editHyperlinkHref(href)
  }

  return chain.run()
}
