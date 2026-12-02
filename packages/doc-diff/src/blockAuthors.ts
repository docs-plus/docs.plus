import * as Y from 'yjs'

import { VOLATILE_BLOCK_ATTRS } from './types'

/** Nested Y types hang off `content.type`; everything else is leaf content. */
const nestedType = (item: Y.Item): Y.AbstractType<unknown> | null => {
  const content = item.content as { type?: unknown }
  return content.type instanceof Y.AbstractType ? (content.type as Y.AbstractType<unknown>) : null
}

/**
 * Live clientIDs under one root item. Attribute items count so task toggles
 * attribute cleanly; volatile attrs do not so identity churn never outranks writers.
 */
const clientIdsUnder = (rootItem: Y.Item): number[] => {
  const clients = new Set<number>()
  const stack: Y.Item[] = [rootItem]

  while (stack.length > 0) {
    const item = stack.pop() as Y.Item
    if (item.deleted) continue
    clients.add(item.id.client)

    const type = nestedType(item)
    if (type === null) continue

    for (let child = type._start; child !== null; child = child.right) stack.push(child)
    for (const [key, mapItem] of type._map) {
      if (!VOLATILE_BLOCK_ATTRS.has(key)) stack.push(mapItem)
    }
  }

  return [...clients].sort((a, b) => a - b)
}

/**
 * Returns one sorted clientID list per top-level block, or null on root-count
 * mismatch. Caller owns `ydoc` and destroys it when done.
 */
export const collectBlockClientIds = (
  ydoc: Y.Doc,
  expectedBlockCount: number,
  fragmentName = 'default'
): number[][] | null => {
  const roots: Y.Item[] = []
  for (let item = ydoc.getXmlFragment(fragmentName)._start; item !== null; item = item.right) {
    if (!item.deleted) roots.push(item)
  }

  if (roots.length !== expectedBlockCount) return null
  return roots.map(clientIdsUnder)
}
