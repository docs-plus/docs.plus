import { canonicalHash, LEGACY_MEDIA_NODE_RENAMES, readNodeDetail } from '@docs.plus/doc-diff'
import { getSchema, Mark, Node } from '@tiptap/core'
import type { Node as PMNode, Schema } from '@tiptap/pm/model'

import { isRecord } from '../../../lib/isRecord'
import { migrationExtensions } from '../../../lib/migration-extensions'

// Diff-only fallback nodes/marks keep unknown future extensions from throwing inside
// `nodeFromJSON` and wiping out the entire section diff, without altering Yjs migrationExtensions.
const UnknownLeafNode = Node.create({
  name: 'unknownLeaf',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      nodeType: { default: '' },
      label: { default: '' },
      signature: { default: '' }
    }
  }
})

const UnknownInlineLeafNode = Node.create({
  name: 'unknownInlineLeaf',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      nodeType: { default: '' },
      label: { default: '' },
      signature: { default: '' }
    }
  }
})

const UnknownTextblockNode = Node.create({
  name: 'unknownTextblock',
  group: 'block',
  content: 'inline*',
  addAttributes() {
    return {
      nodeType: { default: '' },
      signature: { default: '' }
    }
  }
})

const UnknownContainerNode = Node.create({
  name: 'unknownContainer',
  group: 'block',
  content: 'block*',
  addAttributes() {
    return {
      nodeType: { default: '' },
      signature: { default: '' }
    }
  }
})

const UnknownMark = Mark.create({
  name: 'unknownMark',
  addAttributes() {
    return {
      markType: { default: '' },
      signature: { default: '' }
    }
  }
})

let diffSchema: Schema | null = null

export const getDiffSchema = (): Schema =>
  (diffSchema ??= getSchema([
    ...migrationExtensions,
    UnknownLeafNode,
    UnknownInlineLeafNode,
    UnknownTextblockNode,
    UnknownContainerNode,
    UnknownMark
  ]))

function sanitizeMarksForDiff(rawMarks: unknown, schema: Schema): Record<string, unknown>[] | null {
  if (!Array.isArray(rawMarks) || rawMarks.length === 0) return null
  const out: Record<string, unknown>[] = []
  for (const entry of rawMarks) {
    if (!isRecord(entry) || typeof entry.type !== 'string') continue
    if (entry.type in schema.marks) {
      out.push(entry)
    } else {
      out.push({
        type: 'unknownMark',
        attrs: { markType: entry.type, signature: canonicalHash(entry) }
      })
    }
  }
  return out.length > 0 ? out : null
}

function sanitizeNodeForDiff(
  raw: Record<string, unknown>,
  schema: Schema,
  inlineContext = false
): Record<string, unknown> | null {
  const rawType = typeof raw.type === 'string' ? raw.type : ''
  if (!rawType) return null

  if (rawType === 'text') {
    if (typeof raw.text !== 'string' || raw.text.length === 0) return null
    const marks = sanitizeMarksForDiff(raw.marks, schema)
    return marks ? { type: 'text', text: raw.text, marks } : { type: 'text', text: raw.text }
  }

  const mappedType = LEGACY_MEDIA_NODE_RENAMES[rawType] ?? rawType
  const knownType = schema.nodes[mappedType]
  const rawChildren = Array.isArray(raw.content) ? raw.content : null
  const childInlineContext = inlineContext || Boolean(knownType?.isTextblock)
  const children: Record<string, unknown>[] = []
  if (rawChildren) {
    for (const child of rawChildren) {
      if (!isRecord(child)) continue
      const cleanChild = sanitizeNodeForDiff(child, schema, childInlineContext)
      if (cleanChild) children.push(cleanChild)
    }
  }

  if (knownType) {
    const marks = sanitizeMarksForDiff(raw.marks, schema)
    const next: Record<string, unknown> = { type: mappedType }
    if (isRecord(raw.attrs)) next.attrs = raw.attrs
    if (!knownType.isLeaf && children.length > 0) next.content = children
    if (marks) next.marks = marks
    return next
  }

  if (children.length > 0) {
    const hasInlineChild = children.some(
      (child) =>
        child.type === 'text' ||
        (typeof child.type === 'string' && Boolean(schema.nodes[child.type]?.isInline))
    )
    const signature = canonicalHash({ type: rawType, attrs: raw.attrs })
    return {
      type: hasInlineChild ? 'unknownTextblock' : 'unknownContainer',
      attrs: { nodeType: rawType, signature },
      content: children
    }
  }

  return {
    type: inlineContext ? 'unknownInlineLeaf' : 'unknownLeaf',
    attrs: {
      nodeType: rawType,
      label: readNodeDetail(isRecord(raw.attrs) ? raw.attrs : undefined),
      signature: canonicalHash(raw)
    }
  }
}

export const nodesDoc = (nodes: Record<string, unknown>[]): PMNode => {
  const schema = getDiffSchema()
  const content: Record<string, unknown>[] = []
  for (const node of nodes) {
    const clean = sanitizeNodeForDiff(node, schema)
    if (clean) content.push(clean)
  }
  return schema.nodeFromJSON({ type: 'doc', content })
}

export const isUnknownLeaf = (node: PMNode): boolean =>
  node.type.name === 'unknownLeaf' || node.type.name === 'unknownInlineLeaf'
