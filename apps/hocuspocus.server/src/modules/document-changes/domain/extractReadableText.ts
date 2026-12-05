import {
  humanizeNodeType,
  isMermaidCodeBlock,
  isTrackedNonTextLeaf,
  type NodeHit,
  readNodeDetail
} from '@docs.plus/doc-diff'
import type { Node as PMNode } from '@tiptap/pm/model'

import { isUnknownLeaf } from '../../../lib/migration-extensions'
import type { DisplayAndCountText, ExtractReadableTextOptions } from '../types'

export const enclosingMermaidPos = (doc: PMNode, pos: number): number => {
  const clamped = Math.max(0, Math.min(pos, doc.content.size))
  const resolved = doc.resolve(clamped)
  for (let depth = resolved.depth; depth >= 1; depth -= 1) {
    if (isMermaidCodeBlock(resolved.node(depth))) return resolved.before(depth)
  }
  return -1
}

/** Matches either an interior span inside one Mermaid block or an exact outer block span. */
export const singleMermaidSpan = (doc: PMNode, from: number, to: number): NodeHit | null => {
  const start = Math.max(0, Math.min(from, doc.content.size))
  const end = Math.max(start, Math.min(to, doc.content.size))

  const innerStart = enclosingMermaidPos(doc, start)
  if (innerStart !== -1 && innerStart === enclosingMermaidPos(doc, end)) {
    const node = doc.nodeAt(innerStart)
    if (node && isMermaidCodeBlock(node)) return { pos: innerStart, node }
  }

  if (end > start) {
    const direct = doc.nodeAt(start)
    if (direct && isMermaidCodeBlock(direct) && start + direct.nodeSize === end) {
      return { pos: start, node: direct }
    }
  }

  return null
}

export function leafBaseKind(node: PMNode): string {
  if (isUnknownLeaf(node)) {
    return humanizeNodeType(String(node.attrs?.nodeType ?? ''))
  }
  return humanizeNodeType(node.type.name)
}

export function leafDetail(node: PMNode): string {
  if (isUnknownLeaf(node)) {
    return typeof node.attrs?.label === 'string' ? node.attrs.label.trim() : ''
  }
  return readNodeDetail(node.attrs)
}

/** Media, embeds, dividers, and extension atoms carry no text, so render them as readable words. */
export function leafWord(node: PMNode, includeDetail = true): string {
  if (!isTrackedNonTextLeaf(node)) return ' '
  const kind = leafBaseKind(node)
  if (!includeDetail) return ` ${kind} `
  const detail = leafDetail(node)
  return detail ? ` ${kind}: ${detail} ` : ` ${kind} `
}

function walkReadableSlice(
  doc: PMNode,
  start: number,
  end: number,
  sink: {
    hasOutput: () => boolean
    appendSep: (isCell: boolean) => void
    appendDiagram: () => boolean
    appendText: (slice: string) => void
    appendLeaf: (node: PMNode) => boolean
  }
): void {
  let first = true
  let activeRowEnd = -1
  let rowHasContent = false
  let pendingCellSep = false

  const emitBlockBoundary = () => {
    if (first) {
      first = false
      return
    }
    if (pendingCellSep) {
      sink.appendSep(true)
      pendingCellSep = false
      return
    }
    sink.appendSep(false)
  }

  doc.nodesBetween(start, end, (node, pos) => {
    if (activeRowEnd !== -1 && pos >= activeRowEnd) {
      activeRowEnd = -1
      rowHasContent = false
      pendingCellSep = false
    }

    if (node.type.name === 'tableRow') {
      activeRowEnd = pos + node.nodeSize
      rowHasContent = false
      pendingCellSep = false
      return true
    }

    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
      if (activeRowEnd !== -1 && rowHasContent) pendingCellSep = true
      return true
    }

    if (isMermaidCodeBlock(node)) {
      emitBlockBoundary()
      if (sink.appendDiagram() && activeRowEnd !== -1) rowHasContent = true
      return false
    }

    if (node.isText) {
      const slice = (node.text ?? '').slice(Math.max(start, pos) - pos, end - pos)
      if (slice.length > 0) {
        if (pendingCellSep && sink.hasOutput()) {
          sink.appendSep(true)
          pendingCellSep = false
        }
        sink.appendText(slice)
        if (activeRowEnd !== -1) rowHasContent = true
      }
      return false
    }

    if (node.isLeaf) {
      if (node.isBlock) emitBlockBoundary()
      if (sink.appendLeaf(node) && activeRowEnd !== -1) rowHasContent = true
      return false
    }

    if (node.isBlock && node.isTextblock) {
      emitBlockBoundary()
    }
    return true
  })
}

/**
 * Extracts readable text for a ProseMirror slice while:
 * - mapping media, embed, divider, and custom extension leaves through `leafWord`,
 * - summarizing Mermaid `codeBlock` diagrams as `' diagram '` instead of raw syntax, and
 * - keeping table cell boundaries separate (`cellSeparator`, `' | '` for display, `' '` for word counts).
 */
export function extractReadableText(
  doc: PMNode,
  from: number,
  to: number,
  opts: ExtractReadableTextOptions
): string {
  const { blockSeparator, cellSeparator, useLeafWords = true, includeLeafDetail = true } = opts
  const start = Math.max(0, Math.min(from, doc.content.size))
  const end = Math.max(start, Math.min(to, doc.content.size))
  if (start >= end) return ''

  if (singleMermaidSpan(doc, start, end)) {
    return useLeafWords ? ' diagram ' : ' '
  }

  let text = ''
  walkReadableSlice(doc, start, end, {
    hasOutput: () => text.length > 0,
    appendSep: (isCell) => {
      text += isCell ? cellSeparator : blockSeparator
    },
    appendDiagram: () => {
      const label = useLeafWords ? ' diagram ' : ' '
      text += label
      return label.trim().length > 0
    },
    appendText: (slice) => {
      text += slice
    },
    appendLeaf: (node) => {
      const leaf = useLeafWords ? leafWord(node, includeLeafDetail) : ' '
      text += leaf
      return leaf.trim().length > 0
    }
  })

  return text
}

/**
 * Dual-output walk computing both display text (`' | '` table cells, leaf details) and
 * word-count text (`' '` table cells, base leaf kinds only) in one `nodesBetween` pass.
 */
export function extractDisplayAndCountText(
  doc: PMNode,
  from: number,
  to: number
): DisplayAndCountText {
  const start = Math.max(0, Math.min(from, doc.content.size))
  const end = Math.max(start, Math.min(to, doc.content.size))
  if (start >= end) return { display: '', countText: '' }

  if (singleMermaidSpan(doc, start, end)) {
    return { display: ' diagram ', countText: ' diagram ' }
  }

  let display = ''
  let countText = ''
  walkReadableSlice(doc, start, end, {
    hasOutput: () => display.length > 0,
    appendSep: (isCell) => {
      display += isCell ? ' | ' : ' '
      countText += ' '
    },
    appendDiagram: () => {
      display += ' diagram '
      countText += ' diagram '
      return true
    },
    appendText: (slice) => {
      display += slice
      countText += slice
    },
    appendLeaf: (node) => {
      const displayLeaf = leafWord(node, true)
      const countLeaf = leafWord(node, false)
      display += displayLeaf
      countText += countLeaf
      return countLeaf.trim().length > 0
    }
  })

  return { display, countText }
}
