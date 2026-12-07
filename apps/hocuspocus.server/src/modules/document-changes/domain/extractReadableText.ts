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

function clampSliceRange(doc: PMNode, from: number, to: number): { start: number; end: number } {
  const start = Math.max(0, Math.min(from, doc.content.size))
  const end = Math.max(start, Math.min(to, doc.content.size))
  return { start, end }
}

function walkReadableSlice(
  doc: PMNode,
  start: number,
  end: number,
  sink: {
    hasOutput: () => boolean
    appendSep: (isCell: boolean) => void
    onTableRow?: () => void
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
      sink.onTableRow?.()
    }

    if (node.type.name === 'tableRow') {
      activeRowEnd = pos + node.nodeSize
      rowHasContent = false
      pendingCellSep = false
      sink.onTableRow?.()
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
 * Extracts plain surrounding context text for a ProseMirror gap slice, keeping table cell
 * and block separators while turning non-text leaves and Mermaid diagrams into spaces.
 */
export function extractReadableText(
  doc: PMNode,
  from: number,
  to: number,
  opts: ExtractReadableTextOptions
): string {
  const { start, end } = clampSliceRange(doc, from, to)
  if (start >= end) return ''
  if (singleMermaidSpan(doc, start, end)) return ' '

  const { blockSeparator, cellSeparator } = opts
  let text = ''
  walkReadableSlice(doc, start, end, {
    hasOutput: () => text.length > 0,
    appendSep: (isCell) => {
      text += isCell ? cellSeparator : blockSeparator
    },
    appendDiagram: () => {
      text += ' '
      return false
    },
    appendText: (slice) => {
      text += slice
    },
    appendLeaf: () => {
      text += ' '
      return false
    }
  })

  return text
}

/**
 * Dual-output walk computing both display text (`' | '` table cells, comma-separated
 * adjacent media leaves, leaf details) and word-count text (`' '` table cells, base
 * leaf kinds only) in one `nodesBetween` pass.
 */
export function extractDisplayAndCountText(
  doc: PMNode,
  from: number,
  to: number
): DisplayAndCountText {
  const { start, end } = clampSliceRange(doc, from, to)
  if (start >= end) return { display: '', countText: '' }
  if (singleMermaidSpan(doc, start, end)) {
    return { display: ' diagram ', countText: ' diagram ' }
  }

  let display = ''
  let countText = ''
  let prevKind: 'none' | 'text' | 'leaf' | 'cell' = 'none'
  const appendDisplayLeaf = (leaf: string): void => {
    if (prevKind === 'leaf' && display.trim().length > 0) {
      display = `${display.replace(/\s+$/, '')}, ${leaf.trimStart()}`
    } else {
      display += leaf
    }
    prevKind = 'leaf'
  }
  walkReadableSlice(doc, start, end, {
    hasOutput: () => display.length > 0,
    appendSep: (isCell) => {
      display += isCell ? ' | ' : ' '
      countText += ' '
      if (isCell) prevKind = 'cell'
    },
    onTableRow: () => {
      prevKind = 'none'
    },
    appendDiagram: () => {
      appendDisplayLeaf(' diagram ')
      countText += ' diagram '
      return true
    },
    appendText: (slice) => {
      display += slice
      countText += slice
      if (/\S/.test(slice)) prevKind = 'text'
    },
    appendLeaf: (node) => {
      const displayLeaf = leafWord(node, true)
      const countLeaf = leafWord(node, false)
      const hasLeaf = countLeaf.trim().length > 0
      if (hasLeaf) appendDisplayLeaf(displayLeaf)
      else display += displayLeaf
      countText += countLeaf
      return hasLeaf
    }
  })

  return { display, countText }
}
