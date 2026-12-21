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
import { toPortableJson } from './portableJson'

// Mark nesting priority in `@tiptap/markdown` (higher nests outside lower),
// aligned with client priorities via `INLINE_MARKDOWN_PRIORITIES` (below InlineMarkExit 105):
// hyperlink (1000) > textStyle (104) > highlight (103) > sup/sub (102) > bold/italic (100) > inlineCode (99).
// At 101, InlineCode would write `**` inside the backticks, so here it drops below the other marks.
// StarterKit's `code` goes off so `codespan` still imports as `inlineCode`; `foldCodeMark`
// exports stored `code` marks the same way.
// `conversionSchema` swaps the HTML marks separately; keep both sets in step.
const MARKDOWN_SWAPS: Partial<Record<string, (extension: AnyExtension) => Extensions>> = {
  hyperlink: () => [],
  textStyle: (ext) => [ext.extend(createSemanticMarkdownHooks('textStyle'))],
  highlight: (ext) => [ext.extend(createSemanticMarkdownHooks('highlight'))],
  superscript: (ext) => [ext.extend(createSemanticMarkdownHooks('superscript'))],
  subscript: (ext) => [ext.extend(createSemanticMarkdownHooks('subscript'))],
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

export const exportMarkdown = (doc: TiptapDocJson): string =>
  getMarkdownManager().serialize(mapNodes(toPortableJson(doc, { keepEmbeds: true }), foldCodeMark))
