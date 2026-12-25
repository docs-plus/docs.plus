import type { Editor, Range } from '@tiptap/core'
import { getMarkRange } from '@tiptap/core'

import { resolveLiveLinkPos } from '../linkMarkUtils'

/** A live `<a>` follows a co-editor's edits; without one, `nodePos` names the link. */
export type LinkAt =
  { link: HTMLAnchorElement; nodePos?: number } | { link?: HTMLAnchorElement; nodePos: number }

/**
 * `expectedHref` is the raw stored href read at open time, so a stale `nodePos` that lands on
 * another link finds nothing. `undefined` skips that check.
 */
export function markRangeAt(
  editor: Editor,
  {
    link,
    nodePos,
    markName,
    expectedHref
  }: LinkAt & { markName: string; expectedHref: string | undefined }
): Range | null {
  const markType = editor.schema.marks[markName]
  const pos = resolveLiveLinkPos(editor, { link, nodePos, markName })
  if (!markType || pos === undefined) return null
  const docSize = editor.state.doc.content?.size
  if (typeof docSize === 'number' && pos > docSize) return null
  const attrs = expectedHref === undefined ? undefined : { href: expectedHref }
  return getMarkRange(editor.state.doc.resolve(pos), markType, attrs) ?? null
}
