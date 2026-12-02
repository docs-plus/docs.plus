import { Change, ChangeSet, simplifyChanges, type TokenEncoder } from '@tiptap/pm/changeset'
import type { Fragment, Node as PMNode, NodeType } from '@tiptap/pm/model'
import { StepMap } from '@tiptap/pm/transform'

import { matchBlocks } from './matchBlocks'
import { buildDiffTokenEncoder, isBuiltInDiffTokenEncoder } from './tokenEncoder'
import {
  type BlockKey,
  type BlockRange,
  DEFAULT_MAX_BLOCK_TOKENS,
  type DiffDocRangesOptions,
  type DiffDocRangesResult,
  type DiffToken,
  type DocRange,
  MAX_DIFF_LCS_CELLS,
  type TextChangeSpan
} from './types'

interface ChildSlice {
  children: PMNode[]
  starts: number[]
  from: number
  to: number
  aligned: boolean
}

interface DiffContext {
  encoder: TokenEncoder<DiffToken>
  useFastBlockKey: boolean
  maxBlockTokens: number
  maxLcsCells: number
  spans: TextChangeSpan[]
  coarse: boolean
}

/** Length-prefixed node fingerprint matching `buildDiffTokenEncoder` without `toJSON()`. */
const appendFastFingerprint = (
  node: PMNode,
  encoder: TokenEncoder<DiffToken>,
  parts: string[]
): void => {
  if (node.isText) {
    const text = node.text ?? ''
    const markToken = encoder.encodeCharacter(0, node.marks)
    parts.push(`T${String(markToken)}:${text.length}:${text}`)
    return
  }
  const startTok = String(encoder.encodeNodeStart(node))
  if (node.isLeaf) {
    parts.push(`L${startTok.length}:${startTok}`)
    return
  }
  parts.push(`O${startTok.length}:${startTok}`)
  for (let i = 0; i < node.childCount; i += 1) {
    appendFastFingerprint(node.child(i), encoder, parts)
  }
  const endTok = String(encoder.encodeNodeEnd(node))
  parts.push(`C${endTok.length}:${endTok}`)
}

const collectNodeTokens = (
  node: PMNode,
  encoder: TokenEncoder<DiffToken>,
  out: DiffToken[]
): void => {
  if (node.isText) {
    const text = node.text ?? ''
    for (let i = 0; i < text.length; i += 1) {
      out.push(encoder.encodeCharacter(text.charCodeAt(i), node.marks))
    }
    return
  }
  out.push(encoder.encodeNodeStart(node))
  if (node.isLeaf) return
  for (let i = 0; i < node.childCount; i += 1) {
    collectNodeTokens(node.child(i), encoder, out)
  }
  out.push(encoder.encodeNodeEnd(node))
}

const collectFragmentRangeTokens = (
  frag: Fragment,
  encoder: TokenEncoder<DiffToken>,
  start: number,
  end: number,
  out: DiffToken[]
): void => {
  let offset = 0
  for (let i = 0; i < frag.childCount; i += 1) {
    const child = frag.child(i)
    const endOffset = offset + child.nodeSize
    const from = Math.max(offset, start)
    const to = Math.min(endOffset, end)
    if (from < to) {
      if (child.isText) {
        const text = child.text ?? ''
        for (let pos = from; pos < to; pos += 1) {
          out.push(encoder.encodeCharacter(text.charCodeAt(pos - offset), child.marks))
        }
      } else if (child.isLeaf) {
        out.push(encoder.encodeNodeStart(child))
      } else {
        if (from === offset) out.push(encoder.encodeNodeStart(child))
        collectFragmentRangeTokens(
          child.content,
          encoder,
          Math.max(offset + 1, from) - offset - 1,
          Math.min(endOffset - 1, to) - offset - 1,
          out
        )
        if (to === endOffset) out.push(encoder.encodeNodeEnd(child))
      }
    }
    offset = endOffset
  }
}

const blockKeyOf = (
  node: PMNode,
  encoder: TokenEncoder<DiffToken>,
  useFastBlockKey: boolean
): BlockKey => {
  if (useFastBlockKey) {
    const parts: string[] = []
    appendFastFingerprint(node, encoder, parts)
    return { hash: parts.join(''), nodeType: node.type.name }
  }
  const tokens: DiffToken[] = []
  collectNodeTokens(node, encoder, tokens)
  const hash = tokens
    .map((token) => (typeof token === 'number' ? `n${token};` : `s${token.length}:${token}`))
    .join('')
  return { hash, nodeType: node.type.name }
}

const trimTokens = (
  tokA: readonly DiffToken[],
  tokB: readonly DiffToken[],
  encoder: TokenEncoder<DiffToken>
): { prefix: number; endA: number; endB: number } => {
  let prefix = 0
  let endA = tokA.length
  let endB = tokB.length
  while (prefix < endA && prefix < endB && encoder.compareTokens(tokA[prefix], tokB[prefix])) {
    prefix += 1
  }
  while (endA > prefix && endB > prefix && encoder.compareTokens(tokA[endA - 1], tokB[endB - 1])) {
    endA -= 1
    endB -= 1
  }
  return { prefix, endA, endB }
}

const extractChildSlice = (parent: PMNode, range?: DocRange): ChildSlice => {
  const from = range ? Math.max(0, Math.min(range.from, parent.content.size)) : 0
  const to = range ? Math.max(from, Math.min(range.to, parent.content.size)) : parent.content.size
  if (from === to) return { children: [], starts: [], from, to, aligned: true }

  const children: PMNode[] = []
  const starts: number[] = []
  let offset = 0
  for (let i = 0; i < parent.childCount; i += 1) {
    const child = parent.child(i)
    const endOffset = offset + child.nodeSize
    if (offset >= from && endOffset <= to) {
      children.push(child)
      starts.push(offset)
    }
    offset = endOffset
  }

  const aligned =
    children.length > 0 &&
    starts[0] === from &&
    starts[starts.length - 1] + children[children.length - 1].nodeSize === to

  return { children, starts, from, to, aligned }
}

const pushSpan = (spans: TextChangeSpan[], span: TextChangeSpan): void => {
  if (span.fromA === span.toA && span.fromB === span.toB) return
  spans.push(span)
}

const diffShardWithChangeSet = (
  parentTypeA: NodeType,
  childrenA: readonly PMNode[],
  baseA: number,
  parentTypeB: NodeType,
  childrenB: readonly PMNode[],
  baseB: number,
  ctx: DiffContext
): void => {
  const subA = parentTypeA.create(null, childrenA)
  const subB = parentTypeB.create(null, childrenB)
  const set = ChangeSet.create(subA, undefined, ctx.encoder).addSteps(
    subB,
    [new StepMap([0, subA.content.size, subB.content.size])],
    [0]
  )
  for (const change of set.changes) {
    pushSpan(ctx.spans, {
      fromA: baseA + change.fromA,
      toA: baseA + change.toA,
      fromB: baseB + change.fromB,
      toB: baseB + change.toB
    })
  }
}

const isContainerBlock = (node: PMNode): boolean =>
  !node.isTextblock && !node.isLeaf && node.childCount > 0

const childrenWithStarts = (
  parent: PMNode,
  contentStart: number
): { children: PMNode[]; starts: number[] } => {
  const children: PMNode[] = []
  const starts: number[] = []
  let offset = contentStart
  for (let i = 0; i < parent.childCount; i += 1) {
    const child = parent.child(i)
    children.push(child)
    starts.push(offset)
    offset += child.nodeSize
  }
  return { children, starts }
}

const diffChangedBlock = (
  parentTypeA: NodeType,
  blockA: PMNode,
  startA: number,
  parentTypeB: NodeType,
  blockB: PMNode,
  startB: number,
  ctx: DiffContext
): void => {
  if (blockA.nodeSize + blockB.nodeSize <= ctx.maxBlockTokens) {
    diffShardWithChangeSet(parentTypeA, [blockA], startA, parentTypeB, [blockB], startB, ctx)
    return
  }

  // Recurse into large container blocks (tables, lists, blockquotes) so a 1-cell
  // edit in a huge table skips unchanged rows instead of tripping the token cap.
  if (isContainerBlock(blockA) && isContainerBlock(blockB)) {
    if (
      !ctx.encoder.compareTokens(
        ctx.encoder.encodeNodeStart(blockA),
        ctx.encoder.encodeNodeStart(blockB)
      )
    ) {
      pushSpan(ctx.spans, {
        fromA: startA,
        toA: startA + 1,
        fromB: startB,
        toB: startB + 1
      })
    }

    const innerA = childrenWithStarts(blockA, startA + 1)
    const innerB = childrenWithStarts(blockB, startB + 1)
    diffChildList(
      blockA.type,
      innerA.children,
      innerA.starts,
      startA + 1,
      blockB.type,
      innerB.children,
      innerB.starts,
      startB + 1,
      ctx
    )
    return
  }

  const tokA: DiffToken[] = []
  const tokB: DiffToken[] = []
  collectNodeTokens(blockA, ctx.encoder, tokA)
  collectNodeTokens(blockB, ctx.encoder, tokB)
  const { prefix, endA, endB } = trimTokens(tokA, tokB, ctx.encoder)
  const remA = endA - prefix
  const remB = endB - prefix
  if (remA === 0 && remB === 0) return

  if (remA === 0 || remB === 0 || (remA === 1 && remB === 1)) {
    pushSpan(ctx.spans, {
      fromA: startA + prefix,
      toA: startA + endA,
      fromB: startB + prefix,
      toB: startB + endB
    })
    return
  }

  if (remA + remB <= ctx.maxBlockTokens) {
    diffShardWithChangeSet(parentTypeA, [blockA], startA, parentTypeB, [blockB], startB, ctx)
    return
  }

  ctx.coarse = true
  pushSpan(ctx.spans, {
    fromA: startA + prefix,
    toA: startA + endA,
    fromB: startB + prefix,
    toB: startB + endB
  })
}

const diffChildList = (
  parentTypeA: NodeType,
  childrenA: readonly PMNode[],
  startsA: readonly number[],
  baseFromA: number,
  parentTypeB: NodeType,
  childrenB: readonly PMNode[],
  startsB: readonly number[],
  baseFromB: number,
  ctx: DiffContext
): void => {
  if (childrenA.length === 0 && childrenB.length === 0) return

  if (childrenA.length === 0) {
    const endB = startsB[childrenB.length - 1] + childrenB[childrenB.length - 1].nodeSize
    pushSpan(ctx.spans, { fromA: baseFromA, toA: baseFromA, fromB: startsB[0], toB: endB })
    return
  }

  if (childrenB.length === 0) {
    const endA = startsA[childrenA.length - 1] + childrenA[childrenA.length - 1].nodeSize
    pushSpan(ctx.spans, { fromA: startsA[0], toA: endA, fromB: baseFromB, toB: baseFromB })
    return
  }

  const keysA = childrenA.map((child) => blockKeyOf(child, ctx.encoder, ctx.useFastBlockKey))
  const keysB = childrenB.map((child) => blockKeyOf(child, ctx.encoder, ctx.useFastBlockKey))
  const { matches, coarse: lcsCoarse } = matchBlocks(keysA, keysB, ctx.maxLcsCells)
  if (lcsCoarse) ctx.coarse = true

  let cursor = 0
  let posA = baseFromA
  let posB = baseFromB

  while (cursor < matches.length) {
    const current = matches[cursor]
    if (current.kind === 'unchanged') {
      posA = startsA[current.a] + childrenA[current.a].nodeSize
      posB = startsB[current.b] + childrenB[current.b].nodeSize
      cursor += 1
      continue
    }

    let end = cursor
    let firstA = -1
    let lastA = -1
    let firstB = -1
    let lastB = -1
    while (end < matches.length && matches[end].kind !== 'unchanged') {
      const m = matches[end]
      if (m.kind === 'removed' || m.kind === 'changed') {
        if (firstA === -1) firstA = m.a
        lastA = m.a
      }
      if (m.kind === 'added' || m.kind === 'changed') {
        if (firstB === -1) firstB = m.b
        lastB = m.b
      }
      end += 1
    }

    const gapFromA = firstA === -1 ? posA : startsA[firstA]
    const gapToA = lastA === -1 ? posA : startsA[lastA] + childrenA[lastA].nodeSize
    const gapFromB = firstB === -1 ? posB : startsB[firstB]
    const gapToB = lastB === -1 ? posB : startsB[lastB] + childrenB[lastB].nodeSize

    if (gapFromB === gapToB || gapFromA === gapToA || lcsCoarse) {
      pushSpan(ctx.spans, { fromA: gapFromA, toA: gapToA, fromB: gapFromB, toB: gapToB })
    } else if (gapToA - gapFromA + (gapToB - gapFromB) <= ctx.maxBlockTokens) {
      diffShardWithChangeSet(
        parentTypeA,
        childrenA.slice(firstA, lastA + 1),
        gapFromA,
        parentTypeB,
        childrenB.slice(firstB, lastB + 1),
        gapFromB,
        ctx
      )
    } else {
      let curA = gapFromA
      let curB = gapFromB
      let idx = cursor
      while (idx < end) {
        const m = matches[idx]
        if (m.kind === 'removed') {
          const startIdx = m.a
          let endIdx = m.a
          idx += 1
          while (idx < end) {
            const next = matches[idx]
            if (next.kind !== 'removed') break
            endIdx = next.a
            idx += 1
          }
          const toA = startsA[endIdx] + childrenA[endIdx].nodeSize
          pushSpan(ctx.spans, { fromA: startsA[startIdx], toA, fromB: curB, toB: curB })
          curA = toA
          continue
        }
        if (m.kind === 'added') {
          const startIdx = m.b
          let endIdx = m.b
          idx += 1
          while (idx < end) {
            const next = matches[idx]
            if (next.kind !== 'added') break
            endIdx = next.b
            idx += 1
          }
          const toB = startsB[endIdx] + childrenB[endIdx].nodeSize
          pushSpan(ctx.spans, { fromA: curA, toA: curA, fromB: startsB[startIdx], toB })
          curB = toB
          continue
        }
        if (m.kind === 'changed') {
          diffChangedBlock(
            parentTypeA,
            childrenA[m.a],
            startsA[m.a],
            parentTypeB,
            childrenB[m.b],
            startsB[m.b],
            ctx
          )
          curA = startsA[m.a] + childrenA[m.a].nodeSize
          curB = startsB[m.b] + childrenB[m.b].nodeSize
        }
        idx += 1
      }
    }

    posA = gapToA
    posB = gapToB
    cursor = end
  }
}

const toChange = (span: TextChangeSpan): Change =>
  Change.fromJSON({
    fromA: span.fromA,
    toA: span.toA,
    fromB: span.fromB,
    toB: span.toB,
    deleted: span.toA > span.fromA ? [{ length: span.toA - span.fromA, data: 0 }] : [],
    inserted: span.toB > span.fromB ? [{ length: span.toB - span.fromB, data: 0 }] : []
  })

/**
 * Block-sharded ProseMirror diff that bounds Myers work per shard, preventing
 * `MAX_DIFF_SIZE = 5000` stalls on large documents while returning doc-relative spans.
 */
export const diffDocRanges = (
  docA: PMNode,
  docB: PMNode,
  options?: DiffDocRangesOptions
): DiffDocRangesResult => {
  const customEncoder = options?.encoder
  const ctx: DiffContext = {
    encoder: customEncoder ?? buildDiffTokenEncoder(),
    useFastBlockKey: customEncoder === undefined || isBuiltInDiffTokenEncoder(customEncoder),
    maxBlockTokens: options?.maxBlockTokens ?? DEFAULT_MAX_BLOCK_TOKENS,
    maxLcsCells: options?.maxLcsCells ?? MAX_DIFF_LCS_CELLS,
    spans: [],
    coarse: false
  }

  const sliceA = extractChildSlice(docA, options?.rangeA)
  const sliceB = extractChildSlice(docB, options?.rangeB)

  if (sliceA.aligned && sliceB.aligned) {
    diffChildList(
      docA.type,
      sliceA.children,
      sliceA.starts,
      sliceA.from,
      docB.type,
      sliceB.children,
      sliceB.starts,
      sliceB.from,
      ctx
    )
  } else {
    // Mid-block ranges cannot wrap cleanly in `doc`; trim prefix/suffix directly.
    const tokA: DiffToken[] = []
    const tokB: DiffToken[] = []
    collectFragmentRangeTokens(docA.content, ctx.encoder, sliceA.from, sliceA.to, tokA)
    collectFragmentRangeTokens(docB.content, ctx.encoder, sliceB.from, sliceB.to, tokB)
    const { prefix, endA, endB } = trimTokens(tokA, tokB, ctx.encoder)
    const remA = endA - prefix
    const remB = endB - prefix
    if (remA > 0 || remB > 0) {
      if (remA > 0 && remB > 0 && !(remA === 1 && remB === 1)) ctx.coarse = true
      pushSpan(ctx.spans, {
        fromA: sliceA.from + prefix,
        toA: sliceA.from + endA,
        fromB: sliceB.from + prefix,
        toB: sliceB.from + endB
      })
    }
  }

  if (ctx.spans.length === 0 || options?.simplify === false) {
    return { changes: ctx.spans, coarse: ctx.coarse }
  }

  const simplified = simplifyChanges(ctx.spans.map(toChange), docB)
  return {
    changes: simplified.map((change) => ({
      fromA: change.fromA,
      toA: change.toA,
      fromB: change.fromB,
      toB: change.toB
    })),
    coarse: ctx.coarse
  }
}

/**
 * Doc-relative positions of top-level blocks, or null when node types do not
 * match the decoded version in order.
 */
export const buildBlockRanges = (doc: PMNode, types: readonly string[]): BlockRange[] | null => {
  if (doc.childCount !== types.length) return null

  const ranges: BlockRange[] = []
  let offset = 0
  for (let i = 0; i < types.length; i += 1) {
    const child = doc.child(i)
    if (child.type.name !== types[i]) return null
    ranges.push({ from: offset, to: offset + child.nodeSize })
    offset += child.nodeSize
  }
  return ranges
}
