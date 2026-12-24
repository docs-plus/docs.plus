import type { TiptapDocJson } from '../types'
import type { JsonNode } from './mapNodes'

/** DOCX has no task list, so the state travels as a glyph that the import reads back. */
export const CHECKED_BOX = '☑'
export const UNCHECKED_BOX = '☐'
// Follows a box that stands for a checkbox. A box without it is ordinary text.
export const TASK_TAG = '\u2060'

// The converter drops an item with no text, which shifts every number after it.
export const EMPTY_ITEM = '\u200b'

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

const childrenOf = (node: JsonNode): JsonNode[] => (node.content as JsonNode[] | undefined) ?? []

const holdsList = (node: JsonNode): boolean =>
  LIST_TYPES.has(node.type as string) || childrenOf(node).some(holdsList)

// Word collapses a run of spaces, which would take the indent out of code.
const keepSpaces = (line: string): string =>
  line.replace(/\t/g, '    ').replace(/^ +| {2,}/g, (run) => '\u00a0'.repeat(run.length))

/** The node as lines inside one paragraph, or null when it must stay a block. */
const linesOf = (node: JsonNode): JsonNode[][] | null => {
  if (node.type === 'paragraph') return [childrenOf(node)]
  if (node.type === 'codeBlock') {
    const source = childrenOf(node)
      .map((child) => child.text ?? '')
      .join('')
    return source
      .split('\n')
      .map((line) =>
        line ? [{ type: 'text', text: keepSpaces(line), marks: [{ type: 'inlineCode' }] }] : []
      )
  }
  if (node.type !== 'blockquote') return null
  const lines = childrenOf(node).map(linesOf)
  return lines.every((entry) => entry !== null) ? lines.flat() : null
}

// Images do not count: export can remove one, which would leave the item empty.
const hasWords = (node: JsonNode): boolean => String(node.text ?? '').trim().length > 0

// The converter numbers one paragraph per item, so the blocks above the first
// nested list join into that paragraph. Later blocks stay where they are.
const toDocxItem = (item: JsonNode): JsonNode => {
  const children = toDocxBlocks(childrenOf(item))
  const head: JsonNode[] = []
  let joined = 0
  for (; joined < children.length; joined += 1) {
    const lines = linesOf(children[joined])
    if (!lines) break
    for (const [index, line] of lines.entries()) {
      if (joined > 0 || index > 0) head.push({ type: 'hardBreak' })
      for (const node of line) head.push(node)
    }
  }
  if (item.type === 'taskItem') {
    const checked = (item.attrs as JsonNode | undefined)?.checked === true
    const box = checked ? CHECKED_BOX : UNCHECKED_BOX
    head.unshift({ type: 'text', text: `${box}${TASK_TAG} ` })
  } else if (!head.some(hasWords)) {
    head.unshift({ type: 'text', text: EMPTY_ITEM })
  }
  return {
    type: 'listItem',
    content: [{ type: 'paragraph', content: head }, ...children.slice(joined)]
  }
}

// The converter writes a quote as one paragraph, which would merge every item
// of a list inside it, so such a quote gives up its own frame.
const toDocxBlocks = (nodes: JsonNode[]): JsonNode[] =>
  nodes.flatMap((node) => {
    if (node.type === 'blockquote' && holdsList(node)) return toDocxBlocks(childrenOf(node))
    if (node.type === 'listItem' || node.type === 'taskItem') return [toDocxItem(node)]
    if (!node.content) return [node]
    const type = node.type === 'taskList' ? 'bulletList' : node.type
    return [{ ...node, type, content: toDocxBlocks(childrenOf(node)) }]
  })

export const toDocxLists = (doc: TiptapDocJson): TiptapDocJson => ({
  ...doc,
  content: toDocxBlocks((doc.content ?? []) as JsonNode[])
})

const LIST_STYLE_TYPES: Record<string, string> = {
  a: 'lower-alpha',
  A: 'upper-alpha',
  i: 'lower-roman',
  I: 'upper-roman'
}

// The converter ignores `type`, and reads a start of 0 only from `data-start`.
// Serialized text escapes `<`, so this matches real tags only.
export const toDocxListHtml = (html: string): string =>
  html.replace(/<ol\b[^>]*>/g, (tag) => {
    const start = /\sstart="(\d+)"/.exec(tag)?.[1]
    const style = LIST_STYLE_TYPES[/\stype="([aAiI])"/.exec(tag)?.[1] ?? '']
    const extra =
      (start ? ` data-start="${start}"` : '') + (style ? ` style="list-style-type: ${style};"` : '')
    return extra ? `${tag.slice(0, -1)}${extra}>` : tag
  })
