import {
  applySafeMarked,
  createSemanticMarkdownHooks
} from '@docs.plus/doc-diff/inlineMarkdownTags'
import { Hyperlink } from '@docs.plus/extension-hyperlink'
import { InlineCode } from '@docs.plus/extension-inline-code'
import type { AnyExtension, Extensions } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'

import { isRecord } from '../../../lib/isRecord'
import { migrationExtensions } from '../../../lib/migration-extensions'
import type { TiptapDocJson } from '../types'
import { type JsonNode, mapNodes } from './mapNodes'
import { renderMarkdownTable } from './markdownTable'
import { toPortableJson } from './portableJson'

// A higher priority nests outside a lower one, and `INLINE_MARKDOWN_PRIORITIES` holds the shared
// ones. InlineCode sits below bold (100), or `**` would land inside the backticks. StarterKit's
// `code` goes off so `codespan` still imports as `inlineCode`.
// `conversionSchema` swaps the HTML marks separately; keep both sets in step.
const MARKDOWN_SWAPS: Partial<Record<string, (extension: AnyExtension) => Extensions>> = {
  hyperlink: () => [],
  textStyle: (ext) => [ext.extend(createSemanticMarkdownHooks('textStyle'))],
  highlight: (ext) => [ext.extend(createSemanticMarkdownHooks('highlight'))],
  superscript: (ext) => [ext.extend(createSemanticMarkdownHooks('superscript'))],
  subscript: (ext) => [ext.extend(createSemanticMarkdownHooks('subscript'))],
  table: (ext) => [ext.extend({ renderMarkdown: renderMarkdownTable })],
  [InlineCode.name]: (ext) => [ext.extend({ priority: 99 })],
  starterKit: (ext) => [ext.configure({ code: false })]
}

// `@tiptap/markdown` gives a token to the first extension that claims it. That
// order is not documented. Hyperlink goes first so import yields `hyperlink`;
// StarterKit's `link` stays so stored `link` marks still serialize.
const markdownExtensions: Extensions = [
  Hyperlink,
  ...migrationExtensions.flatMap<AnyExtension>(
    (extension) => MARKDOWN_SWAPS[extension.name]?.(extension) ?? [extension]
  )
]

const isCodeMark = (mark: unknown): mark is JsonNode => isRecord(mark) && mark.type === 'code'

const foldCodeMark = (node: JsonNode): JsonNode | null =>
  Array.isArray(node.marks) && node.marks.some(isCodeMark)
    ? {
        ...node,
        marks: node.marks.map((mark) =>
          isCodeMark(mark) ? { ...mark, type: InlineCode.name } : mark
        )
      }
    : null

// `@tiptap/markdown` does not escape block markers, so a paragraph "1. w" or "# z" would import as a
// list or a heading. A sentinel marks the spot: a backslash put in the text would be escaped again.
// Before the second group: a list marker, a heading, a rule or a setext underline at a line start.
// Each stays linear: no two repeats that touch can take the same character.
const BLOCK_MARKERS = [
  /^( *)([-+](?=\s|$)|#(?=#{0,5}(?:\s|$))|-(?= *-[- ]*$)|=(?==* *$))/,
  /^( *(?:\d+|[ivxlcdmIVXLCDM]+|[a-zA-Z]{1,2}))([.)](?=\s|$))/
]

/** A private-use character the document does not hold, so no text of its own turns into a backslash. */
const unusedCharacter = (doc: unknown): string => {
  const used = new Set(JSON.stringify(doc).match(/[\uE000-\uF8FF]/g))
  let code = 0xe000
  while (used.has(String.fromCharCode(code))) code += 1
  return String.fromCharCode(code)
}

// Code takes a backslash as text. Children are not folded yet, so both names occur.
const isAnyCodeMark = (mark: unknown): boolean =>
  isCodeMark(mark) || (isRecord(mark) && mark.type === InlineCode.name)

const escapeLineStart = (node: JsonNode, sentinel: string): JsonNode => {
  const { text } = node
  if (node.type !== 'text' || typeof text !== 'string') return node
  if (Array.isArray(node.marks) && node.marks.some(isAnyCodeMark)) return node
  const marker = BLOCK_MARKERS.find((pattern) => pattern.test(text))
  return marker ? { ...node, text: text.replace(marker, `$1${sentinel}$2`) } : node
}

const escapeBlockMarkers = (node: JsonNode, sentinel: string): JsonNode | null => {
  if (node.type !== 'paragraph' || !Array.isArray(node.content)) return null
  const content = node.content as JsonNode[]
  return {
    ...node,
    content: content.map((child, index) =>
      index === 0 || content[index - 1].type === 'hardBreak'
        ? escapeLineStart(child, sentinel)
        : child
    )
  }
}

// Constructing a manager mutates the global `marked` singleton. Its tokenizers
// accumulate rather than replace (+12 per construction with this set), so a
// per-call manager leaks unboundedly. Lazy: the module has no side effects.
let markdownManager: MarkdownManager | null = null

const createServerMarkdownManager = (): MarkdownManager => {
  const manager = new MarkdownManager({ extensions: markdownExtensions })
  applySafeMarked(manager.instance, { blockHtmlMode: 'allowlisted-prefixes-only' })
  return manager
}

export const getMarkdownManager = (): MarkdownManager =>
  (markdownManager ??= createServerMarkdownManager())

// `@tiptap/markdown` is slow on long runs. Text in a code block keeps its full runs, because no
// slow pattern reads it.
const MAX_RUN = 256

const capRuns = (node: JsonNode): JsonNode | null =>
  node.type !== 'codeBlock' && Array.isArray(node.content)
    ? {
        ...node,
        content: (node.content as JsonNode[]).map((child) =>
          typeof child.text === 'string'
            ? { ...child, text: child.text.replace(/\s+|\\+/g, (run) => run.slice(0, MAX_RUN)) }
            : child
        )
      }
    : null

export const exportMarkdown = (doc: TiptapDocJson): string => {
  const portable = mapNodes(toPortableJson(doc, { keepEmbeds: true }), capRuns)
  const sentinel = unusedCharacter(portable)
  const marked = mapNodes(
    portable,
    (node) => foldCodeMark(node) ?? escapeBlockMarkers(node, sentinel)
  )
  return getMarkdownManager().serialize(marked).replaceAll(sentinel, '\\')
}
