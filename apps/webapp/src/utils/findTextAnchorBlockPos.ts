import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/**
 * Find the document position of the first textblock whose plain text contains `quote`.
 * Uses `node.textBetween(0, node.content.size, '\n')` to mirror `commentAnchor.ts` across
 * inline mark boundaries (bold, link, inline code, etc.).
 */
export function findTextAnchorBlockPos(doc: ProseMirrorNode, quote: string): number | null {
  const needle = quote.trim()
  if (!needle) return null

  let blockPos: number | null = null
  doc.descendants((node, pos) => {
    if (blockPos != null) return false
    if (!node.isTextblock) return true
    if (node.textBetween(0, node.content.size, '\n').indexOf(needle) >= 0) {
      blockPos = pos
    }
    // Textblocks cannot contain nested textblocks; skip inline children.
    return false
  })
  return blockPos
}
