import type {
  CompareChangeStep,
  CompareDecorationsResult,
  SectionCompareStatus
} from '@components/pages/history/types'
import {
  collectCompleteMermaidBlocks,
  collectTouchedMermaidBlocks,
  collectTrackedLeaves,
  diffDocRanges,
  type DocRange,
  humanizeNodeType,
  isMediaSourceReplaced,
  isMermaidCodeBlock,
  isTrackedNonTextLeaf,
  LEGACY_MEDIA_NODE_RENAMES,
  type NodeHit,
  readNodeDetail,
  SILENT_LEAF_NODE_TYPES,
  type TextChangeSpan
} from '@docs.plus/doc-diff'
import type { Node as PMNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import { Decoration } from '@tiptap/pm/view'

export interface BuildCompareDecorationsOptions {
  /** When set, diff only the flat Section matching this `toc-id` (History at a Section). */
  sectionTocId?: string | null
  maxBlockTokens?: number
  maxLcsCells?: number
}

interface SectionRanges {
  headingPos: number
  headingText: string
  flat: DocRange
  nested: DocRange
}

const LIST_CONTAINER_NAMES = new Set(['bulletList', 'orderedList', 'taskList'])

function isPMNode(value: unknown): value is PMNode {
  return (
    value != null &&
    typeof value === 'object' &&
    typeof (value as PMNode).nodeSize === 'number' &&
    typeof (value as PMNode).textBetween === 'function' &&
    typeof (value as PMNode).resolve === 'function'
  )
}

/**
 * Rewrites pre-HyperMultimedia-2.0 PascalCase media types (`Image`, `Youtube`, `Twitter`, ...)
 * when the active schema knows only their camelCase names, allocating nothing on modern docs.
 */
function normalizeLegacyMediaJson(input: unknown, schema: Schema): unknown {
  if (input == null || typeof input !== 'object') return input
  if (Array.isArray(input)) {
    let changed = false
    const next = input.map((item) => {
      const normalized = normalizeLegacyMediaJson(item, schema)
      if (normalized !== item) changed = true
      return normalized
    })
    return changed ? next : input
  }

  const record = input as Record<string, unknown>
  const rawType = typeof record.type === 'string' ? record.type : null
  const renamedType =
    rawType &&
    !(rawType in schema.nodes) &&
    rawType in LEGACY_MEDIA_NODE_RENAMES &&
    LEGACY_MEDIA_NODE_RENAMES[rawType] in schema.nodes
      ? LEGACY_MEDIA_NODE_RENAMES[rawType]
      : null

  const nextContent = Array.isArray(record.content)
    ? normalizeLegacyMediaJson(record.content, schema)
    : record.content

  if (renamedType === null && nextContent === record.content) return input
  return {
    ...record,
    ...(renamedType !== null ? { type: renamedType } : {}),
    ...(nextContent !== record.content ? { content: nextContent } : {})
  }
}

/**
 * Finds the unique top-level heading matching `tocId` and computes both its flat
 * range (up to the next heading of any level) and its nested sub-headings range
 * (up to the next heading of equal or shallower level). Duplicate `toc-id`s count
 * as not found, matching server Section print rules.
 */
function findUniqueSectionRanges(doc: PMNode, tocId: string): SectionRanges | null {
  let matchIndex = -1
  let matchPos = -1
  let matchCount = 0
  let offset = 0

  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i)
    if (child.type.name === 'heading' && child.attrs?.['toc-id'] === tocId) {
      matchIndex = i
      matchPos = offset
      matchCount += 1
    }
    offset += child.nodeSize
  }

  if (matchCount !== 1 || matchIndex < 0) return null

  const heading = doc.child(matchIndex)
  const targetLevel = Number(heading.attrs?.level) || 1
  const headingText = heading.textContent.trim() || 'Untitled section'

  let flatEnd = matchPos + heading.nodeSize
  let nextHeadingIndex = doc.childCount
  for (let i = matchIndex + 1; i < doc.childCount; i += 1) {
    const child = doc.child(i)
    if (child.type.name === 'heading') {
      nextHeadingIndex = i
      break
    }
    flatEnd += child.nodeSize
  }

  let nestedEnd = flatEnd
  for (let i = nextHeadingIndex; i < doc.childCount; i += 1) {
    const child = doc.child(i)
    if (child.type.name === 'heading' && (Number(child.attrs?.level) || 1) <= targetLevel) {
      break
    }
    nestedEnd += child.nodeSize
  }

  return {
    headingPos: matchPos,
    headingText,
    flat: { from: matchPos, to: flatEnd },
    nested: { from: flatEnd, to: nestedEnd }
  }
}

function describeRemovedMedia(node: PMNode): string {
  if (isMermaidCodeBlock(node)) return 'Removed Mermaid diagram'
  if (!isTrackedNonTextLeaf(node)) return ''

  const kind = humanizeNodeType(node.type.name)
  const detail = readNodeDetail(node.attrs, { includeSrcFallback: true })
  return detail ? `Removed ${kind}: ${detail}` : `Removed ${kind}`
}

/** Extracts text removed in `[from, to)`, skipping fully-deleted Mermaid diagrams already shown as chips. */
function removedTextExcludingDeletedDiagrams(
  docA: PMNode,
  fromA: number,
  toA: number,
  removedDiagrams: readonly NodeHit[]
): string {
  if (removedDiagrams.length === 0) {
    return docA.textBetween(fromA, toA, ' ', '')
  }

  const parts: string[] = []
  let cursor = fromA
  for (const hit of removedDiagrams) {
    if (hit.pos > cursor) {
      const chunk = docA.textBetween(cursor, hit.pos, ' ', '').trim()
      if (chunk) parts.push(chunk)
    }
    cursor = Math.max(cursor, hit.pos + hit.node.nodeSize)
  }
  if (cursor < toA) {
    const tail = docA.textBetween(cursor, toA, ' ', '').trim()
    if (tail) parts.push(tail)
  }
  return parts.join(' ')
}

function maxTableColumns(tableNode: PMNode): number {
  let maxCols = 1
  for (let i = 0; i < tableNode.childCount; i += 1) {
    const row = tableNode.child(i)
    let cols = 0
    for (let j = 0; j < row.childCount; j += 1) {
      const cell = row.child(j)
      const colspan = Number(cell.attrs?.colspan)
      cols += Number.isFinite(colspan) && colspan > 0 ? colspan : 1
    }
    if (cols > maxCols) maxCols = cols
  }
  return maxCols
}

/**
 * Wraps a removal `<del>` element so it is always legal inside `$pos.parent`'s DOM
 * (`<tr><td>` inside `table`/`<tbody>`, `<td>` inside `tableRow`, `<li>` inside lists,
 * `<div>` between blocks, and bare inline `<del>` inside textblocks). Prevents browser
 * HTML foster-parenting of deleted table rows/cells outside `<table>`.
 */
function wrapRemovalWidget($pos: ResolvedPos, delEl: HTMLElement): HTMLElement {
  const parentName = $pos.parent.type.name
  if (parentName === 'table') {
    const tr = document.createElement('tr')
    tr.className = 'history-diff-removed-row'
    const td = document.createElement('td')
    td.colSpan = maxTableColumns($pos.parent)
    td.appendChild(delEl)
    tr.appendChild(td)
    return tr
  }
  if (parentName === 'tableRow') {
    const td = document.createElement('td')
    td.className = 'history-diff-removed-cell'
    td.appendChild(delEl)
    return td
  }
  if (LIST_CONTAINER_NAMES.has(parentName)) {
    const li = document.createElement('li')
    li.className = 'history-diff-removed-item'
    li.appendChild(delEl)
    return li
  }
  if (!$pos.parent.isTextblock) {
    const div = document.createElement('div')
    div.className = 'history-diff-removed-block'
    div.appendChild(delEl)
    return div
  }
  return delEl
}

function createRemovedWidget($pos: ResolvedPos, text: string, media = false): HTMLElement {
  const del = document.createElement('del')
  del.className = media ? 'history-diff-removed history-diff-removed-media' : 'history-diff-removed'
  del.textContent = text
  return wrapRemovalWidget($pos, del)
}

function pushTouchedMermaidDecorations(
  docB: PMNode,
  fromB: number,
  toB: number,
  seen: Set<number>,
  decorations: Decoration[]
): void {
  for (const hit of collectTouchedMermaidBlocks(docB, fromB, toB)) {
    if (seen.has(hit.pos)) continue
    seen.add(hit.pos)
    decorations.push(
      Decoration.node(hit.pos, hit.pos + hit.node.nodeSize, {
        class: 'history-diff-diagram-changed'
      })
    )
  }
}

function normalizeSteps(rawSteps: CompareChangeStep[]): CompareChangeStep[] {
  if (rawSteps.length <= 1) return rawSteps
  const sorted = [...rawSteps].sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: CompareChangeStep[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]
    const prev = merged[merged.length - 1]
    if (next.from === prev.from || (prev.to > prev.from && next.from <= prev.to)) {
      prev.to = Math.max(prev.to, next.to)
      continue
    }
    merged.push({ ...next })
  }
  return merged
}

function decorateAddedSide(params: {
  docA: PMNode
  change: TextChangeSpan
  nodeAtB: PMNode | null
  isSingleNonTextNodeB: boolean
  mediaB: readonly NodeHit[]
  sameSrcMergedLeafAttrEdit: boolean
  textBForCompare: string
  stepTo: number
  decorations: Decoration[]
}): { stepTo: number; skipRemovedMediaForAttrEdit: boolean } {
  const {
    docA,
    change,
    nodeAtB,
    isSingleNonTextNodeB,
    mediaB,
    sameSrcMergedLeafAttrEdit,
    textBForCompare,
    decorations
  } = params
  let { stepTo } = params
  let skipRemovedMediaForAttrEdit = false

  if (isSingleNonTextNodeB && nodeAtB) {
    if (!SILENT_LEAF_NODE_TYPES.has(nodeAtB.type.name)) {
      const nodeAtA = change.toA - change.fromA === 1 ? docA.nodeAt(change.fromA) : null
      const isInsertedOrReplacedLeaf =
        nodeAtB.isLeaf &&
        (nodeAtA == null ||
          nodeAtA.type.name !== nodeAtB.type.name ||
          isMediaSourceReplaced(nodeAtA, nodeAtB))

      if (!isInsertedOrReplacedLeaf) {
        skipRemovedMediaForAttrEdit = true
      }

      decorations.push(
        Decoration.node(change.fromB, change.fromB + nodeAtB.nodeSize, {
          class: isInsertedOrReplacedLeaf
            ? 'history-diff-added history-diff-added-leaf'
            : 'history-diff-attr'
        })
      )
      stepTo = change.fromB + nodeAtB.nodeSize
    }
    return { stepTo, skipRemovedMediaForAttrEdit }
  }

  for (const hit of mediaB) {
    decorations.push(
      Decoration.node(hit.pos, hit.pos + hit.node.nodeSize, {
        class: sameSrcMergedLeafAttrEdit
          ? 'history-diff-attr'
          : 'history-diff-added history-diff-added-leaf'
      })
    )
  }
  // Only emit native `<ins>` inline decoration when the span holds text; pure
  // leaf-only or closing-tag boundary spans are already handled above.
  if (textBForCompare.length > 0) {
    decorations.push(
      Decoration.inline(change.fromB, change.toB, {
        nodeName: 'ins',
        class: 'history-diff-added'
      })
    )
  }
  return { stepTo, skipRemovedMediaForAttrEdit }
}

function decorateRemovedSide(params: {
  docA: PMNode
  docB: PMNode
  change: TextChangeSpan
  mediaA: readonly NodeHit[]
  removedDiagramsA: readonly NodeHit[]
  sameSrcMergedLeafAttrEdit: boolean
  decorations: Decoration[]
}): void {
  const { docA, docB, change, mediaA, removedDiagramsA, sameSrcMergedLeafAttrEdit, decorations } =
    params
  const widgetPos = Math.max(0, Math.min(change.fromB, docB.content.size))
  const $widgetPos = docB.resolve(widgetPos)

  // Emit removed-media / removed-diagram chips from `docA.nodesBetween`.
  const removedLeavesA = sameSrcMergedLeafAttrEdit ? [] : mediaA
  const removedChips = [...removedLeavesA, ...removedDiagramsA].sort((a, b) => a.pos - b.pos)
  for (const hit of removedChips) {
    const label = describeRemovedMedia(hit.node)
    if (!label) continue
    decorations.push(
      Decoration.widget(widgetPos, () => createRemovedWidget($widgetPos, label, true), {
        side: -1
      })
    )
  }

  const removedText = removedTextExcludingDeletedDiagrams(
    docA,
    change.fromA,
    change.toA,
    removedDiagramsA
  )
  if (removedText.trim()) {
    decorations.push(
      Decoration.widget(widgetPos, () => createRemovedWidget($widgetPos, removedText), {
        side: -1
      })
    )
  }
}

function buildDecorationsForChanges(
  docA: PMNode,
  docB: PMNode,
  changes: readonly TextChangeSpan[]
): { decorations: Decoration[]; steps: CompareChangeStep[] } {
  const decorations: Decoration[] = []
  const rawSteps: CompareChangeStep[] = []
  const decoratedMermaidPositions = new Set<number>()

  for (const change of changes) {
    const beforeCount = decorations.length
    const stepFrom = Math.max(0, Math.min(change.fromB, docB.content.size))
    let stepTo = Math.max(stepFrom, Math.min(change.toB, docB.content.size))

    const mediaA = collectTrackedLeaves(docA, change.fromA, change.toA)
    const mediaB = collectTrackedLeaves(docB, change.fromB, change.toB)
    const removedDiagramsA = collectCompleteMermaidBlocks(docA, change.fromA, change.toA)

    // Detect mark-only edits: identical non-empty text on both sides, no media leaf change,
    // and not a single non-text node token edit. Paint format-changed inline marks without
    // emitting duplicate `<del>` text.
    const nodeAtB = change.toB > change.fromB ? docB.nodeAt(change.fromB) : null
    const isSingleNonTextNodeB =
      nodeAtB != null && !nodeAtB.isText && change.toB - change.fromB === 1

    const textBForCompare =
      !isSingleNonTextNodeB && change.toB > change.fromB
        ? docB.textBetween(change.fromB, change.toB, '\n', '')
        : ''
    const isMarkOnly =
      !isSingleNonTextNodeB &&
      change.toA > change.fromA &&
      change.toB > change.fromB &&
      mediaA.length === 0 &&
      mediaB.length === 0 &&
      removedDiagramsA.length === 0 &&
      textBForCompare.trim().length > 0 &&
      docA.textBetween(change.fromA, change.toA, '\n', '') === textBForCompare

    if (isMarkOnly) {
      decorations.push(Decoration.inline(change.fromB, change.toB, { class: 'history-diff-mark' }))
    } else {
      // When a wider span (e.g. resized media + adjacent text edit merged by simplifyChanges)
      // contains one same-type leaf whose source URL did not change, treat it as an attr edit
      // instead of emitting a false "Removed <media>" chip.
      const sameSrcMergedLeafAttrEdit =
        !isSingleNonTextNodeB &&
        mediaA.length === 1 &&
        mediaB.length === 1 &&
        mediaA[0].node.type.name === mediaB[0].node.type.name &&
        !isMediaSourceReplaced(mediaA[0].node, mediaB[0].node)

      let skipRemovedMediaForAttrEdit = false
      if (change.toB > change.fromB) {
        const added = decorateAddedSide({
          docA,
          change,
          nodeAtB,
          isSingleNonTextNodeB,
          mediaB,
          sameSrcMergedLeafAttrEdit,
          textBForCompare,
          stepTo,
          decorations
        })
        stepTo = added.stepTo
        skipRemovedMediaForAttrEdit = added.skipRemovedMediaForAttrEdit
      }

      if (change.toA > change.fromA && !skipRemovedMediaForAttrEdit) {
        decorateRemovedSide({
          docA,
          docB,
          change,
          mediaA,
          removedDiagramsA,
          sameSrcMergedLeafAttrEdit,
          decorations
        })
      }
    }

    if (change.toB > change.fromB || decorations.length > beforeCount) {
      pushTouchedMermaidDecorations(docB, stepFrom, stepTo, decoratedMermaidPositions, decorations)
    }

    if (decorations.length > beforeCount) {
      rawSteps.push({ from: stepFrom, to: stepTo })
    }
  }

  return {
    decorations,
    steps: normalizeSteps(rawSteps)
  }
}

/**
 * Diffs two version documents into decorations and stepper positions for the read-only
 * history editor via `@docs.plus/doc-diff`'s block-sharded `diffDocRanges`.
 * Accepts `PMNode` directly (avoiding `toJSON() -> nodeFromJSON()` round-trips) or
 * ProseMirror JSON. No `.check()`: the title-first doc node rejects empty and
 * paragraph-first legacy rows that `nodeFromJSON` handles fine.
 */
export function buildCompareDecorations(
  schema: Schema,
  docAInput: PMNode | unknown,
  docBInput: PMNode | unknown,
  options?: BuildCompareDecorationsOptions
): CompareDecorationsResult {
  let docA: PMNode
  let docB: PMNode
  try {
    docA = isPMNode(docAInput)
      ? docAInput
      : schema.nodeFromJSON(normalizeLegacyMediaJson(docAInput, schema))
    docB = isPMNode(docBInput)
      ? docBInput
      : schema.nodeFromJSON(normalizeLegacyMediaJson(docBInput, schema))
  } catch {
    return { error: 'undecodable' }
  }

  // Omit custom `encoder` so `@docs.plus/doc-diff` keeps its fast fingerprint block-key path
  // while using `buildDiffTokenEncoder()` (which strips `VOLATILE_BLOCK_ATTRS`) internally.
  const diffOpts = {
    ...(options?.maxBlockTokens != null ? { maxBlockTokens: options.maxBlockTokens } : {}),
    ...(options?.maxLcsCells != null ? { maxLcsCells: options.maxLcsCells } : {})
  }

  const sectionTocId = options?.sectionTocId ?? null

  if (sectionTocId) {
    const secB = findUniqueSectionRanges(docB, sectionTocId)
    const secA = findUniqueSectionRanges(docA, sectionTocId)

    if (!secB) {
      return {
        decorations: [],
        steps: [],
        coarse: false,
        sectionStatus: 'not-in-latest',
        sectionHeadingText: secA?.headingText ?? null,
        sectionHeadingPos: null
      }
    }

    if (!secA) {
      // Heading has no match in baseline: fall back to whole-document compare.
      const whole = diffDocRanges(docA, docB, diffOpts)
      const built = buildDecorationsForChanges(docA, docB, whole.changes)
      return {
        decorations: built.decorations,
        steps: built.steps,
        coarse: whole.coarse,
        sectionStatus: 'not-in-baseline',
        sectionHeadingText: secB.headingText,
        sectionHeadingPos: secB.headingPos
      }
    }

    const flat = diffDocRanges(docA, docB, {
      ...diffOpts,
      rangeA: secA.flat,
      rangeB: secB.flat
    })
    const built = buildDecorationsForChanges(docA, docB, flat.changes)

    if (built.decorations.length > 0) {
      return {
        decorations: built.decorations,
        steps: built.steps,
        coarse: flat.coarse,
        sectionStatus: 'changed',
        sectionHeadingText: secB.headingText,
        sectionHeadingPos: secB.headingPos
      }
    }

    // Flat section range was unchanged: check nested sub-headings so the banner
    // can distinguish "Only its sub-headings changed" from "did not change".
    let sectionStatus: SectionCompareStatus = 'unchanged'
    if (secA.nested.to > secA.nested.from || secB.nested.to > secB.nested.from) {
      const nested = diffDocRanges(docA, docB, {
        ...diffOpts,
        rangeA: secA.nested,
        rangeB: secB.nested
      })
      if (nested.changes.length > 0) {
        const nestedBuilt = buildDecorationsForChanges(docA, docB, nested.changes)
        if (nestedBuilt.decorations.length > 0) {
          sectionStatus = 'subheadings-only'
        }
      }
    }

    return {
      decorations: [],
      steps: [],
      coarse: false,
      sectionStatus,
      sectionHeadingText: secB.headingText,
      sectionHeadingPos: secB.headingPos
    }
  }

  const whole = diffDocRanges(docA, docB, diffOpts)
  const built = buildDecorationsForChanges(docA, docB, whole.changes)
  return {
    decorations: built.decorations,
    steps: built.steps,
    coarse: whole.coarse,
    sectionStatus: null,
    sectionHeadingText: null,
    sectionHeadingPos: null
  }
}

/**
 * Builds the single active-step highlight decoration for the isolated stepper plugin,
 * avoiding rebuilding the full diff `DecorationSet` and avoiding any `getClientRects()` calls.
 */
export function buildActiveCompareStepDecoration(
  doc: PMNode,
  step: CompareChangeStep | null | undefined
): Decoration | null {
  if (!step) return null
  const maxPos = doc.content.size
  const from = Math.max(0, Math.min(step.from, maxPos))
  const to = Math.max(from, Math.min(step.to, maxPos))

  if (to > from) {
    const node = doc.nodeAt(from)
    if (node && !node.isText && from + node.nodeSize === to) {
      return Decoration.node(from, to, { class: 'history-diff-step-current' })
    }
    return Decoration.inline(from, to, { class: 'history-diff-step-current' })
  }

  // Point step (pure deletion or removed-media chip): mark the enclosing block or
  // adjacent node so the active change always has a visible ring.
  const $pos = doc.resolve(from)
  if ($pos.depth >= 1) {
    const blockFrom = $pos.before($pos.depth)
    const blockTo = $pos.after($pos.depth)
    if (blockTo > blockFrom) {
      return Decoration.node(blockFrom, blockTo, { class: 'history-diff-step-current' })
    }
  }
  const after = doc.nodeAt(from)
  if (after && !after.isText) {
    return Decoration.node(from, from + after.nodeSize, { class: 'history-diff-step-current' })
  }
  if ($pos.nodeBefore && !$pos.nodeBefore.isText) {
    const prevFrom = from - $pos.nodeBefore.nodeSize
    return Decoration.node(prevFrom, from, { class: 'history-diff-step-current' })
  }
  return null
}
