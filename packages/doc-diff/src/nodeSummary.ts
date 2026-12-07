import type { Node as PMNode } from '@tiptap/pm/model'

import { canonicalizeAttrs } from './canonical'
import { sanitizePlainText } from './sections'

/** Legacy PascalCase HyperMultimedia node names written before v2.0. */
export const LEGACY_MEDIA_NODE_RENAMES: Readonly<Record<string, string>> = {
  Image: 'image',
  Video: 'video',
  Audio: 'audio',
  Youtube: 'youtube',
  Vimeo: 'vimeo',
  SoundCloud: 'soundcloud',
  Twitter: 'x'
}

/** Human-readable labels for known non-text media, embed, and structural leaf nodes. */
export const NON_TEXT_NODE_LABELS: Readonly<Record<string, string>> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  youtube: 'YouTube video',
  vimeo: 'Vimeo video',
  spotify: 'Spotify embed',
  soundcloud: 'SoundCloud embed',
  loom: 'Loom video',
  x: 'X post',
  horizontalRule: 'divider'
}

/** Leaf nodes that represent line breaks or transient upload placeholders, never user content. */
export const SILENT_LEAF_NODE_TYPES: ReadonlySet<string> = new Set([
  'hardBreak',
  'mediaUploadPlaceholder'
])

const DEFAULT_DETAIL_MAX_CHARS = 48

function cleanShortText(value: string, maxChars: number): string {
  const probe = sanitizePlainText(value, maxChars + 1)
  if (probe.length <= maxChars) return probe
  const exact = sanitizePlainText(probe, maxChars)
  if (exact === probe) return probe
  return `${sanitizePlainText(probe, Math.max(1, maxChars - 1)).trimEnd()}…`
}

/** Case-insensitive check for Mermaid diagram code blocks. */
export function isMermaidCodeBlock(node: {
  type: { name: string }
  attrs?: Record<string, unknown> | null
}): boolean {
  if (node.type.name !== 'codeBlock') return false
  const language = node.attrs?.language
  return typeof language === 'string' && language.trim().toLowerCase() === 'mermaid'
}

/** True for non-text leaves (media, embeds, dividers, custom extension atoms) that represent content. */
export function isTrackedNonTextLeaf(node: PMNode): boolean {
  return node.isLeaf && !node.isText && !SILENT_LEAF_NODE_TYPES.has(node.type.name)
}

/**
 * Human label for any known media/embed/divider node or any future custom extension node
 * (`chartBlock` -> `chart block`, `file_attachment` -> `file attachment`).
 */
export function humanizeNodeType(typeName: string): string {
  const canonical = LEGACY_MEDIA_NODE_RENAMES[typeName] ?? typeName
  const known = NON_TEXT_NODE_LABELS[canonical]
  if (known) return known

  const spaced = canonical
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
  const cleaned = cleanShortText(spaced, 40)
  return cleaned || 'content'
}

const GENERIC_PATH_SEGMENTS = new Set(['watch', 'embed', 'share', 'player', 'index', 'view'])
const RAW_UUID_OR_HEX_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,})$/i

function readSafeSrcLabel(rawSrc: string, maxChars: number): string {
  const trimmed = rawSrc.trim()
  if (!trimmed || /^data:/i.test(trimmed) || /^blob:/i.test(trimmed)) return ''
  try {
    const url = new URL(trimmed, 'https://docs.plus')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    const segment = url.pathname.split('/').filter(Boolean).pop() ?? ''
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      decoded = segment
    }
    const cleanSeg = sanitizePlainText(decoded, decoded.length)
    if (
      !cleanSeg ||
      GENERIC_PATH_SEGMENTS.has(cleanSeg.toLowerCase()) ||
      RAW_UUID_OR_HEX_RE.test(cleanSeg)
    ) {
      return ''
    }
    if (cleanSeg.length <= maxChars) return cleanSeg
    return /^https?:\/\//i.test(trimmed) ? cleanShortText(url.hostname, maxChars) : ''
  } catch {
    return ''
  }
}

/** Reads the primary media/embed URL attribute (`src`, `url`, or `href`) if non-empty. */
export function readMediaSource(attrs: Record<string, unknown> | null | undefined): string {
  if (!attrs) return ''
  for (const key of ['src', 'url', 'href'] as const) {
    const value = attrs[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    }
  }
  return ''
}

/**
 * Extracts a short, safe human detail from node attrs in priority order:
 * `caption` -> `alt` -> string `title` -> `label` -> `name`, with an optional URL
 * basename/host fallback (excluding `data:`/`blob:` URIs and query strings).
 */
export function readNodeDetail(
  attrs: Record<string, unknown> | null | undefined,
  options?: { includeSrcFallback?: boolean; maxChars?: number }
): string {
  if (!attrs) return ''
  const maxChars = options?.maxChars ?? DEFAULT_DETAIL_MAX_CHARS

  for (const key of ['caption', 'alt', 'title', 'label', 'name'] as const) {
    const value = attrs[key]
    if (typeof value === 'string') {
      const cleaned = cleanShortText(value, maxChars)
      if (cleaned) return cleaned
    }
  }

  if (options?.includeSrcFallback) {
    const src = readMediaSource(attrs)
    if (src) return readSafeSrcLabel(src, maxChars)
  }

  return ''
}

/** Presentation-only layout attrs on media/embed nodes (resize, float, alignment). */
export const MEDIA_LAYOUT_ATTRS: ReadonlySet<string> = new Set([
  'width',
  'height',
  'maxwidth',
  'display',
  'float',
  'clear',
  'margin',
  'justifyContent',
  'align'
])

/**
 * True when two same-type leaf nodes replaced their underlying asset/source URL
 * (e.g. image/video/audio/embed `src`/`url`/`href` swapped), distinguishing a
 * replacement from an in-place resize, alignment, or caption tweak.
 */
export function isMediaSourceReplaced(nodeA: PMNode, nodeB: PMNode): boolean {
  if (!nodeA.isLeaf || !nodeB.isLeaf || nodeA.type.name !== nodeB.type.name) return false
  return readMediaSource(nodeA.attrs) !== readMediaSource(nodeB.attrs)
}

function splitMediaAttrs(attrs: Record<string, unknown> | null | undefined): {
  content: Record<string, unknown>
  layout: Record<string, unknown>
} {
  const canonical = canonicalizeAttrs(attrs)
  const content: Record<string, unknown> = {}
  const layout: Record<string, unknown> = {}
  if (!canonical) return { content, layout }
  for (const [key, value] of Object.entries(canonical)) {
    if (MEDIA_LAYOUT_ATTRS.has(key)) layout[key] = value
    else content[key] = value
  }
  return { content, layout }
}

/**
 * True when a known media/embed leaf changed only presentation/layout attributes
 * (`width`, `height`, `maxwidth`, `display`, `float`, `clear`, `margin`, `justifyContent`, `align`).
 * Uses `canonicalizeAttrs` so `VOLATILE_BLOCK_ATTRS` (`keyId`), nullish attrs, and deep objects
 * compare consistently. Treated like inline formatting in digests (neutral `Edited` badge).
 */
export function isMediaLayoutOnlyChange(nodeA: PMNode, nodeB: PMNode): boolean {
  if (!isTrackedNonTextLeaf(nodeA) || !isTrackedNonTextLeaf(nodeB)) return false
  if (nodeA.type.name !== nodeB.type.name) return false
  const canonical = LEGACY_MEDIA_NODE_RENAMES[nodeA.type.name] ?? nodeA.type.name
  if (canonical === 'horizontalRule' || !Object.hasOwn(NON_TEXT_NODE_LABELS, canonical))
    return false

  const a = splitMediaAttrs(nodeA.attrs)
  const b = splitMediaAttrs(nodeB.attrs)
  if (JSON.stringify(a.content) !== JSON.stringify(b.content)) return false
  return JSON.stringify(a.layout) !== JSON.stringify(b.layout)
}

export interface NodeHit {
  node: PMNode
  pos: number
}

function clampDocRange(doc: PMNode, from: number, to: number): { start: number; end: number } {
  const start = Math.max(0, Math.min(from, doc.content.size))
  const end = Math.max(start, Math.min(to, doc.content.size))
  return { start, end }
}

function collectCompleteNodes(
  doc: PMNode,
  from: number,
  to: number,
  predicate: (node: PMNode) => boolean
): NodeHit[] {
  const { start, end } = clampDocRange(doc, from, to)
  if (start >= end) return []

  const hits: NodeHit[] = []
  doc.nodesBetween(start, end, (node, pos) => {
    if (pos < start || pos + node.nodeSize > end) return true
    if (predicate(node)) {
      hits.push({ node, pos })
      return false
    }
    return true
  })
  return hits
}

/** Collects tracked non-text leaves wholly contained within `[from, to)`. */
export function collectTrackedLeaves(doc: PMNode, from: number, to: number): NodeHit[] {
  return collectCompleteNodes(doc, from, to, isTrackedNonTextLeaf)
}

/** Collects Mermaid diagram blocks wholly contained within `[from, to)`. */
export function collectCompleteMermaidBlocks(doc: PMNode, from: number, to: number): NodeHit[] {
  return collectCompleteNodes(doc, from, to, isMermaidCodeBlock)
}

/**
 * Collects Mermaid diagram blocks touched by `[from, to]`, including an enclosing
 * Mermaid ancestor at `from` (covers point edits / pure deletions inside a diagram)
 * and any Mermaid block overlapping `(from, to)`.
 */
export function collectTouchedMermaidBlocks(doc: PMNode, from: number, to: number): NodeHit[] {
  const { start, end } = clampDocRange(doc, from, to)
  const hits: NodeHit[] = []
  const seen = new Set<number>()

  const $start = doc.resolve(start)
  for (let depth = $start.depth; depth >= 1; depth -= 1) {
    const ancestor = $start.node(depth)
    if (isMermaidCodeBlock(ancestor)) {
      const pos = $start.before(depth)
      seen.add(pos)
      hits.push({ node: ancestor, pos })
      break
    }
  }

  if (start < end) {
    doc.nodesBetween(start, end, (node, pos) => {
      if (isMermaidCodeBlock(node)) {
        if (!seen.has(pos)) {
          seen.add(pos)
          hits.push({ node, pos })
        }
        return false
      }
      return true
    })
  }

  return hits
}

/** Structural check for an already-parsed ProseMirror `Node` (safe across duplicate package realms). */
export function isPMNode(value: unknown): value is PMNode {
  return (
    value != null &&
    typeof value === 'object' &&
    typeof (value as PMNode).nodeSize === 'number' &&
    typeof (value as PMNode).textBetween === 'function' &&
    typeof (value as PMNode).resolve === 'function'
  )
}

/** True when any node in a ProseMirror JSON tree uses a legacy PascalCase media type. */
export function hasLegacyMediaNodes(input: unknown): boolean {
  if (input == null || typeof input !== 'object') return false
  if (Array.isArray(input)) {
    for (const item of input) {
      if (hasLegacyMediaNodes(item)) return true
    }
    return false
  }
  const record = input as Record<string, unknown>
  if (typeof record.type === 'string' && Object.hasOwn(LEGACY_MEDIA_NODE_RENAMES, record.type)) {
    return true
  }
  if (Array.isArray(record.content)) {
    return hasLegacyMediaNodes(record.content)
  }
  return false
}

/**
 * Copy-on-write rewrite of legacy PascalCase media node names (`Image`, `Youtube`, `Twitter`, ...)
 * to their canonical camelCase names. Returns the exact `input` reference on modern docs.
 * When `knownNodeNames` (e.g. `schema.nodes`) is provided, renames only when the legacy name is
 * absent and its canonical target is present.
 */
export function normalizeLegacyMediaJson<T>(
  input: T,
  knownNodeNames?: Readonly<Record<string, unknown>>
): T {
  if (input == null || typeof input !== 'object') return input
  if (Array.isArray(input)) {
    let changed = false
    const next = input.map((item) => {
      const normalized = normalizeLegacyMediaJson(item, knownNodeNames)
      if (normalized !== item) changed = true
      return normalized
    })
    return (changed ? next : input) as T
  }

  const record = input as Record<string, unknown>
  const rawType = typeof record.type === 'string' ? record.type : null
  let renamedType: string | null = null
  if (rawType !== null && Object.hasOwn(LEGACY_MEDIA_NODE_RENAMES, rawType)) {
    const target = LEGACY_MEDIA_NODE_RENAMES[rawType]
    if (
      knownNodeNames === undefined ||
      (!(rawType in knownNodeNames) && target in knownNodeNames)
    ) {
      renamedType = target
    }
  }

  const nextContent = Array.isArray(record.content)
    ? normalizeLegacyMediaJson(record.content, knownNodeNames)
    : record.content

  if (renamedType === null && nextContent === record.content) return input
  return {
    ...record,
    ...(renamedType !== null ? { type: renamedType } : {}),
    ...(nextContent !== record.content ? { content: nextContent } : {})
  } as T
}
