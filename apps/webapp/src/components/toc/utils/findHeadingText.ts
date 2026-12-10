import type { Editor } from '@tiptap/core'

import { outlineOf } from './outline'

export function findHeadingText(
  editor: Editor | null | undefined,
  headingId: string
): string | null {
  if (!editor || editor.isDestroyed) return null
  return (
    outlineOf(editor.state.doc)
      .find((node) => node.id === headingId)
      ?.text.trim() || null
  )
}
