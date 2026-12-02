import type { Node as PMNode } from '@tiptap/pm/model'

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

function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += ' '
    } else {
      out += value[i]
    }
  }
  return out
}

function cleanShortText(value: string, maxChars: number): string {
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxChars) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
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
    const cleanSeg = stripControlChars(decoded).replace(/\s+/g, ' ').trim()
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

function readMediaSource(attrs: Record<string, unknown> | null | undefined): string {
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

/**
 * True when two same-type leaf nodes replaced their underlying asset/source URL
 * (e.g. image/video/audio/embed `src`/`url`/`href` swapped), distinguishing a
 * replacement from an in-place resize, alignment, or caption tweak.
 */
export function isMediaSourceReplaced(nodeA: PMNode, nodeB: PMNode): boolean {
  if (!nodeA.isLeaf || !nodeB.isLeaf || nodeA.type.name !== nodeB.type.name) return false
  return readMediaSource(nodeA.attrs) !== readMediaSource(nodeB.attrs)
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

/** Collects tracked non-text leaves wholly contained within `[from, to)`. */
export function collectTrackedLeaves(doc: PMNode, from: number, to: number): NodeHit[] {
  const { start, end } = clampDocRange(doc, from, to)
  if (start >= end) return []

  const hits: NodeHit[] = []
  doc.nodesBetween(start, end, (node, pos) => {
    if (pos < start || pos + node.nodeSize > end) return true
    if (isTrackedNonTextLeaf(node)) {
      hits.push({ node, pos })
      return false
    }
    return true
  })
  return hits
}

/** Collects Mermaid diagram blocks wholly contained within `[from, to)`. */
export function collectCompleteMermaidBlocks(doc: PMNode, from: number, to: number): NodeHit[] {
  const { start, end } = clampDocRange(doc, from, to)
  if (start >= end) return []

  const hits: NodeHit[] = []
  doc.nodesBetween(start, end, (node, pos) => {
    if (pos < start || pos + node.nodeSize > end) return true
    if (isMermaidCodeBlock(node)) {
      hits.push({ node, pos })
      return false
    }
    return true
  })
  return hits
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
