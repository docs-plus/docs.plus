import { isRecord, readHeadingLevel } from './internal'
import type { SectionInput } from './types'

export interface PmJsonNode {
  type?: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: Record<string, unknown>[]
  content?: PmJsonNode[]
}

export interface PmJsonDoc {
  type: 'doc'
  content?: PmJsonNode[]
}

export interface DocumentSection extends SectionInput {
  /** 0 = synthetic Preamble (never nests); clamped 1..6 for headings. */
  level: number
  /** Sanitized plain text, capped at `maxHeadingChars` (empty when `includeText: false`). */
  headingText: string
}

export interface SegmentSectionsOptions {
  /** Default 200. */
  maxHeadingChars?: number
  /** Default `true`. Pass `false` on Section-print write paths to skip `blockText` + `sanitizePlainText`. */
  includeText?: boolean
}

const DEFAULT_MAX_HEADING_CHARS = 200
const WHITESPACE_RUN = /\s+/g

// Order matters. Whitespace collapses first so a newline becomes a word break,
// then C0/C1 and Bidi override/isolate controls go. Reversed, `a\nb` would strip to `ab`.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

const clean = (value: string): string =>
  value.replace(WHITESPACE_RUN, ' ').replace(CONTROL_CHARS, '').trim()

/** Counts Unicode code points (treating valid UTF-16 surrogate pairs as one). */
export const countCodePoints = (value: string): number => {
  let count = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    ) {
      i += 1
    }
    count += 1
  }
  return count
}

/** Truncates by Unicode code points so surrogate pairs (emoji, astral CJK) are never split. */
export const sliceCodePoints = (
  value: string,
  maxCodePoints: number
): { text: string; count: number; nextIndex: number } => {
  if (maxCodePoints <= 0) return { text: '', count: 0, nextIndex: 0 }
  let count = 0
  let i = 0
  while (i < value.length && count < maxCodePoints) {
    const code = value.charCodeAt(i)
    const isHighSurrogate = code >= 0xd800 && code <= 0xdbff
    const nextIsLow =
      isHighSurrogate &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    i += nextIsLow ? 2 : 1
    count += 1
  }
  return { text: value.slice(0, i), count, nextIndex: i }
}

const LONE_EDGE_SURROGATES = /^[\uDC00-\uDFFF]+|[\uD800-\uDBFF]+$/g

const stripEdgeLoneSurrogates = (value: string): string => value.replace(LONE_EDGE_SURROGATES, '')

/**
 * Collapses whitespace, strips C0/C1 and Bidi override/isolate controls, and caps by
 * Unicode code points. Slices the head first so a pasted page stays O(maxChars).
 */
export function sanitizePlainText(value: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  const headLength = maxChars * 4 + 256
  if (value.length > headLength) {
    const head = sliceCodePoints(clean(value.slice(0, headLength)), maxChars)
    if (head.count >= maxChars) return stripEdgeLoneSurrogates(head.text)
  }
  return stripEdgeLoneSurrogates(sliceCodePoints(clean(value), maxChars).text)
}

/**
 * Plain text of a stored snapshot's blocks, one run per textblock. Iterative
 * because a stored snapshot's depth is not bounded by write-path caps.
 */
export function blockText(nodes: readonly unknown[], separator: string): string {
  const lines: string[] = []
  const stack: unknown[] = [...nodes].reverse()

  while (stack.length > 0) {
    const node = stack.pop()
    if (!isRecord(node)) continue
    const children = node.content
    if (!Array.isArray(children)) continue

    if (children.some((child) => isRecord(child) && typeof child.text === 'string')) {
      lines.push(
        children
          .map((child) => (isRecord(child) && typeof child.text === 'string' ? child.text : ''))
          .join('')
      )
    }

    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i]
      if (isRecord(child) && Array.isArray(child.content)) stack.push(child)
    }
  }

  return lines.join(separator)
}

/** Stored attributes are stranger-written on a public document, so both are read defensively. */
const readTocId = (value: unknown, maxChars: number): string | null => {
  if (typeof value !== 'string') return null
  const cleanId = sanitizePlainText(value, maxChars)
  return cleanId.length > 0 ? cleanId : null
}

/**
 * Flat `heading block*` in, one section per heading out. Keeps the raw `heading`
 * node intact so `computeSectionPrints` validates raw `attrs['toc-id']` via `isUsableTocId`.
 */
export function segmentSections(
  doc: { content?: unknown } | null | undefined,
  options?: SegmentSectionsOptions
): DocumentSection[] {
  const content = doc && Array.isArray(doc.content) ? doc.content : []
  const maxHeadingChars = options?.maxHeadingChars ?? DEFAULT_MAX_HEADING_CHARS
  const includeText = options?.includeText ?? true

  const sections: DocumentSection[] = []
  let current: DocumentSection | null = null

  for (const node of content) {
    if (!isRecord(node)) continue

    if (node.type === 'heading') {
      const attrs = isRecord(node.attrs) ? node.attrs : {}
      current = {
        tocId: readTocId(attrs['toc-id'], maxHeadingChars),
        level: readHeadingLevel(attrs.level),
        headingText: includeText ? sanitizePlainText(blockText([node], ' '), maxHeadingChars) : '',
        heading: node,
        nodes: []
      }
      sections.push(current)
      continue
    }

    if (current === null) {
      // Pre-heading nodes (legacy title-first violations). Level 0 keeps Preamble out of nesting.
      current = { tocId: null, level: 0, headingText: '', heading: null, nodes: [] }
      sections.push(current)
    }
    current.nodes.push(node)
  }

  return sections
}
