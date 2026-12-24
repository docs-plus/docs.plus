import type {
  BuildCompareDecorationsOptions,
  CompareChangeStep,
  CompareDecorationsResult
} from '@components/pages/history/types'
import {
  collectCompleteMermaidBlocks,
  collectTouchedMermaidBlocks,
  collectTrackedLeaves,
  diffDocRanges,
  humanizeNodeType,
  isMediaSourceReplaced,
  isMermaidCodeBlock,
  isPMNode,
  isTrackedNonTextLeaf,
  type NodeHit,
  normalizeLegacyMediaJson,
  readNodeDetail,
  SILENT_LEAF_NODE_TYPES,
  type TextChangeSpan
} from '@docs.plus/doc-diff'
import type { Node as PMNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import { Decoration } from '@tiptap/pm/view'

import { getActiveSectionSpan, lookupUniqueSectionRanges } from './sectionRanges'

const LIST_CONTAINER_NAMES = new Set(['bulletList', 'orderedList', 'taskList'])
const LIST_ITEM_NAMES = new Set(['listItem', 'taskItem'])

type CompareSuccess = Exclude<CompareDecorationsResult, { error: 'undecodable' }>
type DiffSpanOptions = Pick<BuildCompareDecorationsOptions, 'maxBlockTokens' | 'maxLcsCells'>

function makeCompareResult(overrides: Partial<CompareSuccess> = {}): CompareSuccess {
  return {
    decorations: [],
    steps: [],
    coarse: false,
    sectionStatus: null,
    sectionHeadingText: null,
    sectionHeadingPos: null,
    hasSubheadings: false,
    autoExpandedSubheadings: false,
    ...overrides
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

/** Wraps `<del>` in DOM valid for `$pos.parent` so browsers never foster-parent deleted table rows/cells outside `<table>`. */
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
    stepTo,
    decorations
  } = params

  if (isSingleNonTextNodeB && nodeAtB) {
    if (SILENT_LEAF_NODE_TYPES.has(nodeAtB.type.name)) {
      return { stepTo, skipRemovedMediaForAttrEdit: false }
    }
    const nodeAtA = change.toA - change.fromA === 1 ? docA.nodeAt(change.fromA) : null
    const isInsertedOrReplacedLeaf =
      nodeAtB.isLeaf &&
      (nodeAtA == null ||
        nodeAtA.type.name !== nodeAtB.type.name ||
        isMediaSourceReplaced(nodeAtA, nodeAtB))

    decorations.push(
      Decoration.node(change.fromB, change.fromB + nodeAtB.nodeSize, {
        class: isInsertedOrReplacedLeaf
          ? 'history-diff-added history-diff-added-leaf'
          : 'history-diff-attr'
      })
    )
    return {
      stepTo: change.fromB + nodeAtB.nodeSize,
      skipRemovedMediaForAttrEdit: !isInsertedOrReplacedLeaf
    }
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
  if (textBForCompare.length > 0) {
    decorations.push(
      Decoration.inline(change.fromB, change.toB, {
        nodeName: 'ins',
        class: 'history-diff-added'
      })
    )
  }
  return { stepTo, skipRemovedMediaForAttrEdit: false }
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

type Span = { from: number; to: number }

/** One node on the way down to a textblock; `from` and `to` bound its content. */
type Level = { name: string; from: number; to: number }

/** `levels` runs from the top block down to the textblock itself. */
type Textblock = { start: number; node: PMNode; levels: readonly Level[] }

/** One walk for all blocks: `resolve` for each block is quadratic in a long list. */
const textblocksIn = (doc: PMNode, { from, to }: Span): Textblock[] => {
  const blocks: Textblock[] = []
  const above = new Map<PMNode, Level[]>()
  doc.nodesBetween(from, to, (node, pos, parent) => {
    const level = { name: node.type.name, from: pos + 1, to: pos + node.nodeSize - 1 }
    const levels = [...(above.get(parent!) ?? []), level]
    above.set(node, levels)
    if (!node.isTextblock) return true
    if (pos >= from && pos < to) blocks.push({ start: level.from, node, levels })
    return false
  })
  return blocks
}

const isListNode = (name: string) => LIST_CONTAINER_NAMES.has(name) || LIST_ITEM_NAMES.has(name)

const ancestorNames = ({ levels }: Textblock) => levels.slice(0, -1).map(({ name }) => name)

/** How many levels of `block` also hold `pos`. */
const sharedDepth = ({ levels }: Textblock, pos: number) =>
  levels.findLastIndex(({ from, to }) => from <= pos && to >= pos) + 1

/** The textblock that holds `pos`, from blocks in document order. */
const blockAt = (blocks: readonly Textblock[], pos: number): Textblock | null => {
  let low = 0
  let high = blocks.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const block = blocks[middle]
    if (pos < block.start) high = middle - 1
    else if (pos > block.start + block.node.content.size) low = middle + 1
    else return block
  }
  return null
}

/** Where the unchanged token at `posB` sits in A, or null when a change holds it. */
const unchangedPosA = (changes: readonly TextChangeSpan[], shift: number, posB: number) => {
  let offset = shift
  for (const { fromB, toA, toB } of changes) {
    if (posB < fromB) break
    if (posB < toB) return null
    offset = toA - toB
  }
  return posB + offset
}

/** Pairs each textblock of B with the textblock of A that it was: by position, then by equal text. */
const pairTextblocks = (
  blocksA: readonly Textblock[],
  blocksB: readonly Textblock[],
  changes: readonly TextChangeSpan[],
  shift: number
): Map<number, Textblock> => {
  const pairs = new Map<number, Textblock>()
  const claimed = new Set<number>()
  const claim = (start: number, blockA: Textblock) => {
    claimed.add(blockA.start)
    pairs.set(start, blockA)
  }
  const atPosition = (start: number) => {
    const posA = unchangedPosA(changes, shift, start)
    const blockA = posA == null ? null : blockAt(blocksA, posA)
    return blockA && !claimed.has(blockA.start) ? blockA : null
  }

  // The diff can align two lines that only share their first letters, so equal lines go first.
  for (const { start, node } of blocksB) {
    const blockA = node.content.size ? atPosition(start) : null
    if (blockA && blockA.node.textContent === node.textContent) claim(start, blockA)
  }
  const spare = new Map<string, { next: number; blocks: Textblock[] }>()
  for (const blockA of blocksA) {
    if (!blockA.node.content.size || claimed.has(blockA.start)) continue
    const same = spare.get(blockA.node.textContent)
    if (same) same.blocks.push(blockA)
    else spare.set(blockA.node.textContent, { next: 0, blocks: [blockA] })
  }
  for (const { start, node } of blocksB) {
    if (!node.content.size || pairs.has(start)) continue
    const same = spare.get(node.textContent)
    if (same && same.next < same.blocks.length) claim(start, same.blocks[same.next++])
  }
  // Text first: an empty block has only its end token, which the diff may have moved.
  for (const empty of [false, true]) {
    for (const { start, node } of blocksB) {
      if (!node.content.size !== empty || pairs.has(start)) continue
      const blockA = atPosition(start)
      if (blockA) claim(start, blockA)
    }
  }
  return pairs
}

/**
 * The list blocks of B that an outdent, a split, a join, a type change or an empty new item moved.
 * Such a change holds no text, so the text marks miss it.
 */
function findRestructuredBlocks(
  docA: PMNode,
  docB: PMNode,
  changes: readonly TextChangeSpan[],
  rangeA: Span,
  rangeB: Span
): (Span & { fromA: number })[] {
  if (!changes.length) return []
  const blocksA = textblocksIn(docA, rangeA)
  const blocksB = textblocksIn(docB, rangeB)
  const pairs = pairTextblocks(blocksA, blocksB, changes, rangeA.from - rangeB.from)
  const paired = new Set([...pairs.values()].map(({ start }) => start))
  let spareEmpty = blocksA.filter(
    ({ start, node }) => !node.content.size && !paired.has(start)
  ).length

  const moved = new Map<number, { block: Textblock; fromA: number }>()
  let previous: { a: number; b: number; moved: boolean } | null = null
  for (const block of blocksB) {
    const { start, node } = block
    const namesB = ancestorNames(block)
    const blockA = pairs.get(start)
    if (!blockA) {
      if (node.content.size || !namesB.some(isListNode)) continue
      if (spareEmpty > 0) spareEmpty -= 1
      else moved.set(start, { block, fromA: rangeA.from })
      continue
    }
    const namesA = ancestorNames(blockA)
    const rewrapped = namesA.join() !== namesB.join()
    // A list that split or joined here shows only in what the two neighbours share.
    const parted: boolean =
      !!previous &&
      !previous.moved &&
      sharedDepth(blockA, previous.a) !== sharedDepth(block, previous.b)
    const changed = (rewrapped || parted) && [...namesA, ...namesB].some(isListNode)
    if (changed) moved.set(start, { block, fromA: blockA.start })
    previous = { a: blockA.start, b: start, moved: rewrapped }
  }

  // Nodes that keep a block in place; a mark does not climb into one of them.
  const kept = new Set<number>()
  for (const { start, levels } of blocksB) {
    if (!moved.has(start)) levels.forEach(({ from }) => kept.add(from))
  }

  const blocks = new Map<number, Span & { fromA: number }>()
  for (const { block, fromA } of moved.values()) {
    const { levels } = block
    let d = levels.length - 1
    while (d > 0 && isListNode(levels[d - 1].name) && !kept.has(levels[d - 1].from)) d -= 1
    const from = levels[d].from - 1
    if (!blocks.has(from)) blocks.set(from, { from, to: levels[d].to + 1, fromA })
  }
  return [...blocks.values()]
}

/** True when a node mark already covers the whole span. */
const isMarked = (doc: PMNode, decorations: readonly Decoration[], { from, to }: Span) =>
  decorations.some(
    (d) => d.from <= from && d.to >= to && d.to === d.from + (doc.nodeAt(d.from)?.nodeSize ?? 0)
  )

function buildDecorationsForChanges(
  docA: PMNode,
  docB: PMNode,
  changes: readonly TextChangeSpan[],
  ranges: { a?: Span; b?: Span },
  flatBounds?: { endA: number; endB: number }
): { decorations: Decoration[]; steps: CompareChangeStep[]; hasFlatChange: boolean } {
  const decorations: Decoration[] = []
  const rawSteps: CompareChangeStep[] = []
  const decoratedMermaidPositions = new Set<number>()
  let hasFlatChange = false

  for (const change of changes) {
    const beforeCount = decorations.length
    const stepFrom = Math.max(0, Math.min(change.fromB, docB.content.size))
    let stepTo = Math.max(stepFrom, Math.min(change.toB, docB.content.size))

    const mediaA = collectTrackedLeaves(docA, change.fromA, change.toA)
    const mediaB = collectTrackedLeaves(docB, change.fromB, change.toB)
    const removedDiagramsA = collectCompleteMermaidBlocks(docA, change.fromA, change.toA)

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
      pushTouchedMermaidDecorations(docB, stepFrom, stepTo, decoratedMermaidPositions, decorations)
      rawSteps.push({ from: stepFrom, to: stepTo })
      if (flatBounds && (change.fromA < flatBounds.endA || change.fromB < flatBounds.endB)) {
        hasFlatChange = true
      }
      continue
    }

    // A wider merged span holding one same-type, same-src leaf is an attr edit, not a removal.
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

    if (change.toB > change.fromB || decorations.length > beforeCount) {
      pushTouchedMermaidDecorations(docB, stepFrom, stepTo, decoratedMermaidPositions, decorations)
    }

    if (decorations.length > beforeCount) {
      rawSteps.push({ from: stepFrom, to: stepTo })
      if (flatBounds && (change.fromA < flatBounds.endA || change.fromB < flatBounds.endB)) {
        hasFlatChange = true
      }
    }
  }

  const restructured = findRestructuredBlocks(
    docA,
    docB,
    changes,
    ranges.a ?? { from: 0, to: docA.content.size },
    ranges.b ?? { from: 0, to: docB.content.size }
  )
  for (const { from, to, fromA } of restructured) {
    if (isMarked(docB, decorations, { from, to })) continue
    decorations.push(Decoration.node(from, to, { class: 'history-diff-attr' }))
    rawSteps.push({ from, to })
    if (flatBounds && (fromA < flatBounds.endA || from < flatBounds.endB)) hasFlatChange = true
  }

  return {
    decorations,
    steps: normalizeSteps(rawSteps),
    hasFlatChange
  }
}

function diffSpan(
  docA: PMNode,
  docB: PMNode,
  diffOpts: DiffSpanOptions,
  rangeA?: { from: number; to: number },
  rangeB?: { from: number; to: number }
): { decorations: Decoration[]; steps: CompareChangeStep[]; coarse: boolean } {
  const diff = diffDocRanges(docA, docB, {
    ...diffOpts,
    ...(rangeA ? { rangeA } : {}),
    ...(rangeB ? { rangeB } : {})
  })
  const built = buildDecorationsForChanges(docA, docB, diff.changes, { a: rangeA, b: rangeB })
  return { decorations: built.decorations, steps: built.steps, coarse: diff.coarse }
}

function diffCombinedSectionSpan(
  docA: PMNode,
  docB: PMNode,
  diffOpts: DiffSpanOptions,
  rangeA: { from: number; to: number },
  rangeB: { from: number; to: number },
  flatBounds: { endA: number; endB: number }
): {
  span: { decorations: Decoration[]; steps: CompareChangeStep[]; coarse: boolean }
  hasFlatChange: boolean
} {
  const diff = diffDocRanges(docA, docB, { ...diffOpts, rangeA, rangeB })
  const ranges = { a: rangeA, b: rangeB }
  const built = buildDecorationsForChanges(docA, docB, diff.changes, ranges, flatBounds)
  return {
    span: { decorations: built.decorations, steps: built.steps, coarse: diff.coarse },
    hasFlatChange: built.hasFlatChange
  }
}

function buildSectionCompareDecorations(
  docA: PMNode,
  docB: PMNode,
  sectionTocId: string,
  diffOpts: DiffSpanOptions,
  options?: BuildCompareDecorationsOptions
): CompareSuccess {
  const lookupB = lookupUniqueSectionRanges(docB, sectionTocId)
  const lookupA = lookupUniqueSectionRanges(docA, sectionTocId)
  const secA = lookupA.status === 'found' ? lookupA.ranges : null

  if (lookupB.status !== 'found') {
    return makeCompareResult({
      sectionStatus: lookupB.status === 'duplicate' ? 'duplicate' : 'not-in-active',
      sectionHeadingText: secA?.headingText ?? null
    })
  }

  const secB = lookupB.ranges
  const includeSubheadings = Boolean(options?.includeSubheadings)
  const includeSubheadingsUserChoice = Boolean(options?.includeSubheadingsUserChoice)
  const sectionMeta = (hasSubheadings: boolean) => ({
    sectionHeadingText: secB.headingText,
    sectionHeadingPos: secB.headingPos,
    hasSubheadings
  })

  if (lookupA.status === 'duplicate') {
    return makeCompareResult({ ...sectionMeta(secB.hasSubheadings), sectionStatus: 'duplicate' })
  }

  if (!secA) {
    // Newly added section in B: diff empty baseline strictly against B's active section span
    // so changes outside this section never leak into the diff.
    const emptyRange = { from: 0, to: 0 }
    let autoExpandedSubheadings = false
    let built = diffSpan(
      docA,
      docB,
      diffOpts,
      emptyRange,
      getActiveSectionSpan(secB, includeSubheadings)
    )

    if (
      built.decorations.length === 0 &&
      secB.hasSubheadings &&
      !includeSubheadings &&
      !includeSubheadingsUserChoice
    ) {
      built = diffSpan(docA, docB, diffOpts, emptyRange, getActiveSectionSpan(secB, true))
      if (built.decorations.length > 0) autoExpandedSubheadings = true
    }

    if (built.decorations.length === 0) {
      built = {
        decorations: [
          Decoration.node(secB.headingPos, secB.headingEndPos, { class: 'history-diff-added' })
        ],
        steps: [{ from: secB.headingPos, to: secB.headingEndPos }],
        coarse: built.coarse
      }
    }

    return makeCompareResult({
      ...built,
      ...sectionMeta(secB.hasSubheadings),
      sectionStatus: 'added',
      autoExpandedSubheadings
    })
  }

  const hasSubheadings = secB.hasSubheadings || secA.hasSubheadings

  if (includeSubheadings && hasSubheadings) {
    // Diff the combined span once and classify flat vs subheadings-only from change coordinates.
    const { span: combined, hasFlatChange } = diffCombinedSectionSpan(
      docA,
      docB,
      diffOpts,
      getActiveSectionSpan(secA, true),
      getActiveSectionSpan(secB, true),
      { endA: secA.flat.to, endB: secB.flat.to }
    )
    if (combined.decorations.length === 0) {
      return makeCompareResult({ ...sectionMeta(hasSubheadings), sectionStatus: 'unchanged' })
    }
    return makeCompareResult({
      ...combined,
      ...sectionMeta(hasSubheadings),
      sectionStatus: hasFlatChange ? 'changed' : 'subheadings-only'
    })
  }

  const flat = diffSpan(docA, docB, diffOpts, secA.flat, secB.flat)
  if (flat.decorations.length > 0) {
    return makeCompareResult({ ...flat, ...sectionMeta(hasSubheadings), sectionStatus: 'changed' })
  }

  // Flat range unchanged: inspect nested sub-headings and auto-expand unless the user pinned flat.
  if (hasSubheadings) {
    const nested = diffSpan(docA, docB, diffOpts, secA.nested, secB.nested)
    if (nested.decorations.length > 0) {
      return makeCompareResult({
        ...(includeSubheadingsUserChoice ? {} : { ...nested, autoExpandedSubheadings: true }),
        ...sectionMeta(true),
        sectionStatus: 'subheadings-only'
      })
    }
  }

  return makeCompareResult({ ...sectionMeta(hasSubheadings), sectionStatus: 'unchanged' })
}

/**
 * Diffs two version documents (`PMNode` or ProseMirror JSON) into Compare decorations and steps.
 * Skips `.check()` because the title-first doc schema rejects empty and paragraph-first legacy rows.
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
      : schema.nodeFromJSON(normalizeLegacyMediaJson(docAInput, schema.nodes))
    docB = isPMNode(docBInput)
      ? docBInput
      : schema.nodeFromJSON(normalizeLegacyMediaJson(docBInput, schema.nodes))
  } catch {
    return { error: 'undecodable' }
  }

  // Omit custom `encoder` so `@docs.plus/doc-diff` keeps its fast fingerprint block-key path
  // while using `buildDiffTokenEncoder()` (which strips `VOLATILE_BLOCK_ATTRS`) internally.
  const diffOpts: DiffSpanOptions = {
    ...(options?.maxBlockTokens != null ? { maxBlockTokens: options.maxBlockTokens } : {}),
    ...(options?.maxLcsCells != null ? { maxLcsCells: options.maxLcsCells } : {})
  }

  const sectionTocId = options?.sectionTocId ?? null
  if (sectionTocId) {
    return buildSectionCompareDecorations(docA, docB, sectionTocId, diffOpts, options)
  }

  return makeCompareResult(diffSpan(docA, docB, diffOpts))
}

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
