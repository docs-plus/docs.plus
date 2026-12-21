/**
 * Minimal TipTap extensions for schema migration (JSON ↔ Yjs).
 *
 * Must stay in parity with the editor (`TipTap.tsx`): any node/mark that can
 * appear in stored Yjs must be registered here or migration encode fails.
 */

import { canonicalHash, LEGACY_MEDIA_NODE_RENAMES, readNodeDetail } from '@docs.plus/doc-diff'
import { HyperMultimediaKit } from '@docs.plus/extension-hypermultimedia'
import { InlineCode } from '@docs.plus/extension-inline-code'
import { Extension, getSchema, Mark, Node } from '@tiptap/core'
import Heading from '@tiptap/extension-heading'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import type { Node as PMNode, Schema } from '@tiptap/pm/model'
import { StarterKit } from '@tiptap/starter-kit'

import { isRecord } from './isRecord'
import {
  isOldSchema,
  type PMNode as LegacyPMNode,
  renameMediaNodes,
  transformNestedToFlat
} from './schema-migration'

const MigrationHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      'toc-id': { default: null }
    }
  }
})

/** Matches `MediaUploadPlaceholder` in webapp (upload-in-progress atom). */
const MediaUploadPlaceholderNode = Node.create({
  name: 'mediaUploadPlaceholder',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      progress: { default: 0 },
      fileName: { default: '' },
      fileType: { default: 'image' },
      uploadId: { default: '' },
      localUrl: { default: null },
      width: { default: null },
      height: { default: null }
    }
  }
})

// Mirrors every attribute the webapp Hyperlink mark declares: ProseMirror drops
// unknown attrs on re-encode, so an absent stub silently strips stored values.
// `title`/`image` are preview metadata that older clients stored.
const Hyperlink = Mark.create({
  name: 'hyperlink',
  addAttributes() {
    return {
      href: { default: null },
      target: { default: null },
      rel: { default: null },
      class: { default: null },
      title: { default: null },
      image: { default: null }
    }
  }
})

/** Webapp-only stored attrs (ParagraphStyle's `paragraphStyle`, UniqueID's
 * `toc-id` on tables/hyperlink marks; heading's lives on MigrationHeading).
 * Registered so re-encode preserves stored values instead of restamping. */
const StoredWebappAttrs = Extension.create({
  name: 'migrationStoredWebappAttrs',
  addGlobalAttributes() {
    return [
      { types: ['paragraph'], attributes: { paragraphStyle: { default: null } } },
      { types: ['table', 'hyperlink'], attributes: { 'toc-id': { default: null } } }
    ]
  }
})

const TextStyle = Mark.create({
  name: 'textStyle',
  addAttributes() {
    return { color: { default: null } }
  }
})

const Highlight = Mark.create({
  name: 'highlight',
  addAttributes() {
    return { color: { default: null } }
  }
})

export const migrationExtensions = [
  StarterKit.configure({ heading: false }),
  MigrationHeading,
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.configure({ resizable: false }),
  TableRow,
  TableHeader,
  TableCell,
  InlineCode,
  Superscript,
  Subscript,
  HyperMultimediaKit.configure({
    // Inline, matching the webapp (TipTap.tsx). Content expressions are only
    // evaluated by an explicit `.check()`, never by toYdoc/fromYdoc, so this is
    // byte-identical on every transform path. The inline setting exists so a schema
    // built from this set validates paragraph-wrapped images the way the editor does.
    Image: { inline: true },
    Video: true,
    Audio: true,
    Youtube: true,
    Vimeo: true,
    SoundCloud: true,
    Spotify: true,
    Loom: true,
    X: true
  }),
  MediaUploadPlaceholderNode,
  Hyperlink,
  TextStyle,
  Highlight,
  StoredWebappAttrs
]

// Built lazily so this module keeps no top-level side effects. One Schema for
// the process: a ProseMirror node binds to the schema that made it, so two
// memos over one list would mint nodes that are not interchangeable.
let migrationSchema: Schema | null = null
export const getMigrationSchema = (): Schema => (migrationSchema ??= getSchema(migrationExtensions))

// Diff-only fallback nodes/marks keep unknown future extensions from throwing inside
// `nodeFromJSON` and failing version/change diffs, without altering Yjs migrationExtensions.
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

/** Normalizes pre-flat or pre-HyperMultimedia-2.0 stored docs without allocating on modern docs. */
export const normalizeStoredDoc = (raw: unknown): LegacyPMNode | null => {
  if (!isRecord(raw)) return null
  const flattened = isOldSchema(raw) ? transformNestedToFlat(raw) : raw
  return renameMediaNodes(flattened)
}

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

export const nodesToDiffDoc = (nodes: readonly Record<string, unknown>[]): PMNode => {
  const schema = getDiffSchema()
  const content: Record<string, unknown>[] = []
  for (const node of nodes) {
    const clean = sanitizeNodeForDiff(node, schema)
    if (clean) content.push(clean)
  }
  return schema.nodeFromJSON({ type: 'doc', content })
}

export const parseDiffDoc = (raw: unknown): PMNode => {
  if (!isRecord(raw) || raw.type !== 'doc') {
    throw new Error('Expected ProseMirror doc JSON')
  }
  const rawContent = Array.isArray(raw.content) ? raw.content : []
  const nodes: Record<string, unknown>[] = []
  for (const entry of rawContent) {
    if (isRecord(entry)) nodes.push(entry)
  }
  return nodesToDiffDoc(nodes)
}

const UNKNOWN_DIFF_NODE_TYPES = new Set([
  'unknownLeaf',
  'unknownInlineLeaf',
  'unknownTextblock',
  'unknownContainer'
])

export const isUnknownLeaf = (node: PMNode): boolean =>
  node.type.name === 'unknownLeaf' || node.type.name === 'unknownInlineLeaf'

/** Unwraps a tolerant diff placeholder node back to its stored `attrs.nodeType`. */
export const resolveDiffNodeType = (node: PMNode): string =>
  UNKNOWN_DIFF_NODE_TYPES.has(node.type.name) &&
  typeof node.attrs?.nodeType === 'string' &&
  node.attrs.nodeType.length > 0
    ? node.attrs.nodeType
    : node.type.name
