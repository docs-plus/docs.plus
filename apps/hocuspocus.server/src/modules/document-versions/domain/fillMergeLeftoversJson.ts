import { Fragment, type Node as PMNode } from '@tiptap/pm/model'

import { getMigrationSchema } from '../../../lib/migration-extensions'

type JsonNode = { type?: string; content?: JsonNode[] }

// The client's rule too: the table plugin drops a table with no cell, so the row gets one.
const withFillerCell = (node: PMNode): PMNode =>
  node.type.spec.tableRole === 'row' && node.childCount === 0
    ? node.type.create(null, node.type.contentMatch.defaultType!.createAndFill())
    : node

/**
 * Adds, in place, the filler nodes that the pad draws where a two-user merge left a
 * container empty (y-tiptap patch). Every other fault stays for `.check()` to refuse.
 * An explicit stack, because a stored snapshot has no depth cap.
 */
export const fillMergeLeftoversJson = (doc: JsonNode): void => {
  const schema = getMigrationSchema()
  // The doc node itself is not filled: the pad never draws filler at the root.
  const stack: JsonNode[] = [...(doc.content ?? [])]

  while (stack.length > 0) {
    const node = stack.pop()!
    const type = schema.nodes[node.type ?? '']
    if (!type || type.isLeaf || type.inlineContent) continue

    const content = node.content ?? []
    for (const child of content) stack.push(child)

    const childTypes = content.map((child) => schema.nodes[child.type ?? ''])
    // An unknown type or bare text is no merge leftover, and `create()` throws on text.
    if (childTypes.some((childType) => !childType || childType.isText)) continue

    const children = Fragment.fromArray(childTypes.map((childType) => childType.create()))
    if (type.validContent(children)) continue
    const fill = type.contentMatch.fillBefore(children, true)
    if (fill) node.content = [...fill.content.map((n) => withFillerCell(n).toJSON()), ...content]
  }
}
