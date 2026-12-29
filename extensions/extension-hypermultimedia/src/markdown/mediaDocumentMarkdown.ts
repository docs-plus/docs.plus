import {
  Extension,
  type JSONContent,
  type MarkdownParseHelpers,
  type MarkdownToken
} from '@tiptap/core'

const MEDIA_DOCUMENT_TOKEN_NAME = 'hm_media_document'

const PARAGRAPH_FIRST_NODES = new Set(['listItem', 'taskItem'])

// Tiptap exports a list item that starts with media as an empty marker line, then the media.
// marked reads that as plain text, so import joins the two lines again.
// The first branch matches a code fence, which must stay as it is.
const EMPTY_ITEM_LEAD_RE =
  /(^[ \t>]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\2|(?![\s\S])))|^([ \t>]*(?:[-*+]|[\da-z]+\.)(?: \[[ x]\])?) (?:&nbsp;)?\n[ \t>]+(?=!\[)/gim

const isBlankInline = (node: JSONContent): boolean =>
  node.type === 'hardBreak' || (node.type === 'text' && !node.text?.trim())

// Markdown drops the space at the edge of a block, so keeping it would change the next export.
function trimInlineRun(run: readonly JSONContent[]): JSONContent[] {
  let start = 0
  let end = run.length
  while (start < end && isBlankInline(run[start])) start += 1
  while (end > start && isBlankInline(run[end - 1])) end -= 1
  return run.slice(start, end).map((node, index, kept) => {
    if (node.type !== 'text') return node
    let text = node.text ?? ''
    if (index === 0) text = text.trimStart()
    if (index === kept.length - 1) text = text.trimEnd()
    return { ...node, text }
  })
}

/** Moves block media out of paragraphs and headings, in order, and inline media into a paragraph. */
function placeMedia(
  nodes: readonly JSONContent[],
  blockMedia: ReadonlySet<string>,
  inlineMedia: ReadonlySet<string>
): JSONContent[] {
  const isBlockMedia = (node: JSONContent): boolean => blockMedia.has(node.type ?? '')

  return nodes.flatMap((node): JSONContent[] => {
    // Tiptap unwraps a paragraph that holds one image, even when the image is inline.
    if (inlineMedia.has(node.type ?? '')) return [{ type: 'paragraph', content: [node] }]
    if (!node.content) return [node]

    if (node.type !== 'paragraph' && node.type !== 'heading') {
      const content = placeMedia(node.content, blockMedia, inlineMedia)
      if (PARAGRAPH_FIRST_NODES.has(node.type ?? '') && content[0]?.type !== 'paragraph') {
        content.unshift({ type: 'paragraph', content: [] })
      }
      return [{ ...node, content }]
    }

    if (!node.content.some(isBlockMedia)) return [node]

    const blocks: JSONContent[] = []
    let run: JSONContent[] = []
    const flushRun = () => {
      const content = trimInlineRun(run)
      if (content.length > 0) blocks.push({ ...node, content })
      run = []
    }
    for (const child of node.content) {
      if (isBlockMedia(child)) {
        flushRun()
        blocks.push(child)
      } else {
        run.push(child)
      }
    }
    flushRun()
    return blocks
  })
}

// Module scope, because Tiptap before 3.35.3 registers every editor's tokenizers on one marked.
let isLexingMediaDocument = false

/**
 * marked reads media as inline tokens, so Tiptap nests block media in a paragraph, which the
 * schema forbids. One token around the whole source gives one place to repair the parsed result.
 * Never claim `paragraph` instead: Tiptap also exports with the first handler, and drops the text.
 */
export function createMediaDocumentMarkdownExtension(
  blockMedia: readonly string[],
  inlineMedia: readonly string[]
): Extension {
  const blockNames = new Set(blockMedia)
  const inlineNames = new Set(inlineMedia)

  return Extension.create({
    name: 'mediaDocumentMarkdown',
    // Tiptap registers by priority, and marked tries the last tokenizer registered first.
    priority: 1,
    markdownTokenName: MEDIA_DOCUMENT_TOKEN_NAME,

    markdownTokenizer: {
      name: MEDIA_DOCUMENT_TOKEN_NAME,
      level: 'block' as const,
      // Without `start`, Tiptap calls `tokenize` to look for one inside every paragraph.
      start: () => -1,
      tokenize: (src, _tokens, lexer): MarkdownToken | undefined => {
        if (isLexingMediaDocument || !src.includes('![')) return undefined
        // Tiptap turns blank lines at the end of a token into paragraphs, so leave them out.
        let end = src.length
        while (' \t\n'.includes(src[end - 1])) end -= 1
        const raw = src.slice(0, end)
        const source = raw.replace(EMPTY_ITEM_LEAD_RE, (match, fence, _marks, lead) =>
          fence ? match : `${lead} `
        )
        isLexingMediaDocument = true
        try {
          return { type: MEDIA_DOCUMENT_TOKEN_NAME, raw, tokens: lexer.blockTokens(source) }
        } finally {
          isLexingMediaDocument = false
        }
      }
    },

    parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
      const parseBlocks = helpers.parseBlockChildren ?? helpers.parseChildren
      return placeMedia(parseBlocks(token.tokens ?? []), blockNames, inlineNames)
    }
  })
}
