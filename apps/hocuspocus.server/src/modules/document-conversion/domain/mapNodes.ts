import { isRecord } from '../../../lib/isRecord'

export type JsonNode = Record<string, unknown>

export const childrenOf = (node: JsonNode): JsonNode[] =>
  Array.isArray(node.content) ? (node.content as JsonNode[]) : []

/** The number a list counts from: a stored or Word value, or 1 when nothing can count from it. */
export const toStart = (value: unknown): number => {
  const start = Number(value ?? 1)
  return Number.isSafeInteger(start) && start >= 0 ? start : 1
}

/** A node to put in place of this one, `'drop'` to leave it out, or null to keep it. The result's children are walked too. */
export type NodeSwap = (node: JsonNode) => JsonNode | 'drop' | null

interface Frame {
  source: unknown[]
  target: JsonNode[]
}

/**
 * A copy of the tree with `swap` applied to every node. Iterative by the same
 * rule as `encodeContent`: an explicit stack, so deep input cannot overflow it.
 */
export const mapNodes = <T extends { content?: unknown }>(doc: T, swap: NodeSwap): T => {
  const content: JsonNode[] = []
  const stack: Frame[] = [
    { source: Array.isArray(doc.content) ? doc.content : [], target: content }
  ]

  while (stack.length > 0) {
    const { source, target } = stack.pop() as Frame
    for (const child of source) {
      if (!isRecord(child)) continue
      const swapped = swap(child)
      if (swapped === 'drop') continue
      const copy: JsonNode = { ...(swapped ?? child) }
      if (Array.isArray(copy.content)) {
        const nested: JsonNode[] = []
        stack.push({ source: copy.content, target: nested })
        copy.content = nested
      }
      target.push(copy)
    }
  }

  return { ...doc, content }
}
