import { isSafeHref } from '@docs.plus/extension-hyperlink'
import type { Editor } from '@tiptap/core'
import { DOMSerializer, type Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { copyRichContentWithMode } from '@utils/clipboard'

import type { CopySectionResult, SerializedSectionSlice } from '../types'
import { findUniqueSectionRanges, getActiveSectionSpan } from './sectionRanges'

function longestBacktickRun(text: string): number {
  let maxRun = 0
  let currentRun = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '`') {
      currentRun += 1
      if (currentRun > maxRun) maxRun = currentRun
    } else {
      currentRun = 0
    }
  }
  return maxRun
}

function buildCodeFence(code: string): string {
  return '`'.repeat(Math.max(3, longestBacktickRun(code) + 1))
}

function wrapInlineCode(text: string): string {
  if (!text) return ''
  const fence = '`'.repeat(longestBacktickRun(text) + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

function escapeMarkdownHref(href: string): string {
  return href.replace(/\)/g, '%29').replace(/\s/g, '%20')
}

function getPlainTextMediaSrc(node: PMNode): string {
  const raw = typeof node.attrs?.src === 'string' ? node.attrs.src.trim() : ''
  if (!raw || !isSafeHref(raw)) return ''
  return escapeMarkdownHref(raw)
}

function getLinkHref(node: PMNode): string | null {
  for (const mark of node.marks) {
    if (mark.type.name !== 'hyperlink' && mark.type.name !== 'link') continue
    const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href.trim() : ''
    if (href && isSafeHref(href)) return href
  }
  return null
}

function hasInlineCodeMark(node: PMNode): boolean {
  return node.marks.some((mark) => mark.type.name === 'inlineCode' || mark.type.name === 'code')
}

function serializeInlineNode(node: PMNode): string {
  if (node.isText) {
    const raw = node.text ?? ''
    return hasInlineCodeMark(node) ? wrapInlineCode(raw) : raw
  }
  if (node.type.name === 'hardBreak') return '\n'
  if (node.type.name === 'image') {
    const src = getPlainTextMediaSrc(node)
    const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt.trim() : ''
    if (alt && src) return `![${alt}](${src})`
    return src || alt
  }
  return node.textContent
}

function serializeInlineContent(parent: PMNode): string {
  let out = ''
  let activeHref: string | null = null
  let linkBuffer = ''

  const flushLink = () => {
    if (!activeHref) return
    const trimmed = linkBuffer.trim()
    const escapedHref = escapeMarkdownHref(activeHref)
    if (!trimmed || trimmed === activeHref) {
      out += linkBuffer || escapedHref
    } else {
      out += `[${linkBuffer}](${escapedHref})`
    }
    activeHref = null
    linkBuffer = ''
  }

  parent.forEach((child) => {
    const href = child.isText ? getLinkHref(child) : null
    if (href) {
      if (activeHref && activeHref !== href) flushLink()
      activeHref = href
      linkBuffer += serializeInlineNode(child)
      return
    }

    flushLink()
    out += serializeInlineNode(child)
  })

  flushLink()
  return out
}

function serializeListItem(item: PMNode, marker: string, continuationIndent: number): string {
  const blocks: string[] = []
  item.forEach((child) => {
    const serialized = serializeBlockNode(child)
    if (serialized !== null) blocks.push(serialized)
  })

  if (blocks.length === 0) return marker.trimEnd()

  const indent = ' '.repeat(continuationIndent)
  const [first, ...rest] = blocks
  const firstLines = first.split('\n')
  const lines = [
    `${marker}${firstLines[0]}`,
    ...firstLines.slice(1).map((line) => (line ? `${indent}${line}` : ''))
  ]

  for (const block of rest) {
    for (const line of block.split('\n')) {
      lines.push(line ? `${indent}${line}` : '')
    }
  }

  return lines.join('\n')
}

function serializeTable(node: PMNode): string {
  const rows: { cells: string[]; isHeaderRow: boolean }[] = []

  node.forEach((row) => {
    if (row.type.name !== 'tableRow') return
    const cells: string[] = []
    let hasHeaderCell = false

    row.forEach((cell) => {
      if (cell.type.name === 'tableHeader') hasHeaderCell = true
      const cellBlocks: string[] = []
      cell.forEach((block) => {
        const text = serializeBlockNode(block)
        if (text) cellBlocks.push(text)
      })
      const cellText = cellBlocks
        .join(' ')
        .replace(/\r?\n+/g, ' ')
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\|')
      cells.push(cellText)
    })

    rows.push({ cells, isHeaderRow: hasHeaderCell })
  })

  if (rows.length === 0) return ''

  const lines: string[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    lines.push(`| ${row.cells.join(' | ')} |`)
    if (i === 0 && row.isHeaderRow && row.cells.length > 0) {
      lines.push(`| ${row.cells.map(() => '---').join(' | ')} |`)
    }
  }

  return lines.join('\n')
}

function serializeBlockNode(node: PMNode): string | null {
  switch (node.type.name) {
    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level) || 1))
      const text = serializeInlineContent(node).trim()
      const prefix = '#'.repeat(level)
      return text ? `${prefix} ${text}` : prefix
    }

    case 'paragraph':
      return serializeInlineContent(node)

    case 'codeBlock': {
      const language = typeof node.attrs?.language === 'string' ? node.attrs.language.trim() : ''
      const code = node.textContent
      const fence = buildCodeFence(code)
      if (!code) return `${fence}${language}\n${fence}`
      const body = code.endsWith('\n') ? code : `${code}\n`
      return `${fence}${language}\n${body}${fence}`
    }

    case 'blockquote': {
      const inner = serializeFragmentToPlainText(node.content)
      if (!inner) return '>'
      return inner
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
    }

    case 'bulletList': {
      const items: string[] = []
      node.forEach((item) => {
        items.push(serializeListItem(item, '- ', 2))
      })
      return items.join('\n')
    }

    case 'orderedList': {
      const start = Number(node.attrs?.start) || 1
      const items: string[] = []
      let index = start
      node.forEach((item) => {
        const marker = `${index}. `
        items.push(serializeListItem(item, marker, marker.length))
        index += 1
      })
      return items.join('\n')
    }

    case 'taskList': {
      const items: string[] = []
      node.forEach((item) => {
        const marker = item.attrs?.checked ? '- [x] ' : '- [ ] '
        items.push(serializeListItem(item, marker, 2))
      })
      return items.join('\n')
    }

    case 'table':
      return serializeTable(node)

    case 'horizontalRule':
      return '---'

    default: {
      if (node.isAtom) {
        const src = getPlainTextMediaSrc(node)
        const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption.trim() : ''
        if (src && caption) return `${caption} (${src})`
        return src || caption || null
      }
      const fallback = node.textContent.trim()
      return fallback || null
    }
  }
}

function serializeFragmentToPlainText(fragment: Fragment): string {
  const blocks: string[] = []
  fragment.forEach((node) => {
    const serialized = serializeBlockNode(node)
    if (serialized !== null && serialized !== '') {
      blocks.push(serialized)
    }
  })
  return blocks.join('\n\n')
}

/**
 * Serializes from the ProseMirror doc (never live view DOM) so diff widgets and fold crinkles
 * cannot leak, and strips `toc-id` / `data-docsplus-pad` so live-pad paste runs `PadUniqueID`.
 */
export function serializeSectionSlice(
  doc: PMNode,
  schema: Schema,
  tocId: string,
  includeSubheadings: boolean,
  domDocument?: Document
): SerializedSectionSlice | null {
  const targetDoc = domDocument ?? (typeof document !== 'undefined' ? document : undefined)
  if (!targetDoc) return null

  const ranges = findUniqueSectionRanges(doc, tocId)
  if (!ranges) return null

  const span = getActiveSectionSpan(ranges, includeSubheadings)
  const slice = doc.slice(span.from, span.to)

  const container = targetDoc.createElement('div')
  const serializer = DOMSerializer.fromSchema(schema)
  const domFragment = serializer.serializeFragment(slice.content, { document: targetDoc })
  container.appendChild(domFragment)

  const tagged = container.querySelectorAll('[toc-id], [data-toc-id], [data-docsplus-pad]')
  for (const el of tagged) {
    el.removeAttribute('toc-id')
    el.removeAttribute('data-toc-id')
    el.removeAttribute('data-docsplus-pad')
  }

  return {
    html: container.innerHTML,
    text: serializeFragmentToPlainText(slice.content),
    headingText: ranges.headingText
  }
}

export async function copySectionToClipboard(
  editor: Editor | null,
  tocId: string,
  includeSubheadings: boolean
): Promise<CopySectionResult> {
  if (!editor || editor.isDestroyed) return 'unavailable'

  const serialized = serializeSectionSlice(
    editor.state.doc,
    editor.schema,
    tocId,
    includeSubheadings
  )
  if (!serialized) return 'unavailable'

  return copyRichContentWithMode(serialized.html, serialized.text)
}
