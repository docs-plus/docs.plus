import {
  collectTouchedMermaidBlocks,
  collectTrackedLeaves,
  humanizeNodeType,
  isMediaSourceReplaced,
  isMermaidCodeBlock,
  type TextChangeSpan
} from '@docs.plus/doc-diff'
import type { Node as PMNode } from '@tiptap/pm/model'

import { hasVisibleText, sanitizePlainText } from '../../../lib/sanitizePlainText'
import type { ClassifiedChange } from '../types'
import {
  extractDisplayAndCountText,
  leafBaseKind,
  leafDetail,
  singleMermaidSpan
} from './extractReadableText'

const MAX_TASK_LABEL_CHARS = 80

function spanMatchesNodeStartOrWhole(doc: PMNode, from: number, to: number): PMNode | null {
  if (to <= from) return null
  const node = doc.nodeAt(from)
  if (!node || node.isText) return null
  if (to - from === 1 || from + node.nodeSize === to) return node
  return null
}

/**
 * Describes an in-place change whose extracted display text is equal on both sides:
 * - multi-diagram or leaf+diagram merged edits,
 * - replaced or attr-updated media, embeds, or custom extension leaves,
 * - toggled task checkboxes (`taskItem.attrs.checked`), and
 * - code block language changes.
 * Pure inline formatting (bold, highlight, link href) returns `null` so it keeps `magnitude: null`.
 */
function describeSameTextChange(
  docA: PMNode,
  docB: PMNode,
  change: TextChangeSpan
): { label: string; dedupeKey: string; cursorEndB: number } | null {
  const mermaidsA = collectTouchedMermaidBlocks(docA, change.fromA, change.toA)
  const mermaidsB = collectTouchedMermaidBlocks(docB, change.fromB, change.toB)
  const changedMermaids =
    mermaidsA.length > 0 && mermaidsB.length > 0
      ? mermaidsB.filter((hitB, idx) => {
          const hitA = mermaidsA[idx]
          return !hitA || hitA.node.textContent !== hitB.node.textContent
        })
      : []

  const leavesA = collectTrackedLeaves(docA, change.fromA, change.toA)
  const leavesB = collectTrackedLeaves(docB, change.fromB, change.toB)

  if (changedMermaids.length > 0 || (leavesB.length > 0 && leavesA.length > 0)) {
    const parts: string[] = []
    let cursorEndB = change.toB

    if (changedMermaids.length > 0) {
      parts.push(changedMermaids.length === 1 ? 'diagram updated' : 'diagrams updated')
      const lastMermaid = changedMermaids.at(-1)!
      cursorEndB = Math.max(cursorEndB, lastMermaid.pos + lastMermaid.node.nodeSize)
    }

    if (leavesB.length > 0 && leavesA.length > 0) {
      if (leavesB.length === 1) {
        const hitB = leavesB[0]
        const leafA = leavesA.length === 1 ? leavesA[0].node : null
        const kind = leafBaseKind(hitB.node)
        const detail = leafDetail(hitB.node)
        const replaced = leafA !== null && isMediaSourceReplaced(leafA, hitB.node)
        const verb = replaced ? 'replaced' : 'updated'
        parts.push(detail ? `${kind} ${verb}: ${detail}` : `${kind} ${verb}`)
        cursorEndB = Math.max(cursorEndB, hitB.pos + hitB.node.nodeSize)
      } else {
        for (let i = 0; i < leavesB.length && parts.length < 3; i += 1) {
          const leafB = leavesB[i].node
          const leafA = leavesA[i]?.node ?? null
          const kind = leafBaseKind(leafB)
          const verb = leafA && isMediaSourceReplaced(leafA, leafB) ? 'replaced' : 'updated'
          const entry = `${kind} ${verb}`
          if (!parts.includes(entry)) parts.push(entry)
        }
      }
    }

    const keyParts: string[] = []
    if (changedMermaids.length > 0) {
      keyParts.push(`m:${changedMermaids[0].pos}:${changedMermaids.at(-1)!.pos}`)
    }
    if (leavesB.length > 0) {
      keyParts.push(`l:${leavesB[0].pos}:${leavesB.at(-1)!.pos}`)
    }
    return {
      label: parts.join(', '),
      dedupeKey: keyParts.join('+'),
      cursorEndB
    }
  }

  const nodeA = spanMatchesNodeStartOrWhole(docA, change.fromA, change.toA)
  const nodeB = spanMatchesNodeStartOrWhole(docB, change.fromB, change.toB)
  if (nodeA && nodeB) {
    if (
      nodeA.type.name === 'taskItem' &&
      nodeB.type.name === 'taskItem' &&
      Boolean(nodeA.attrs?.checked) !== Boolean(nodeB.attrs?.checked)
    ) {
      const state = nodeB.attrs?.checked ? 'checked' : 'unchecked'
      const taskText = sanitizePlainText(nodeB.textContent, MAX_TASK_LABEL_CHARS)
      return {
        label: taskText ? `${state}: ${taskText}` : `task ${state}`,
        dedupeKey: `task:${change.fromB}`,
        cursorEndB: Math.max(change.toB, change.fromB + nodeB.nodeSize)
      }
    }

    if (
      nodeA.type.name === 'codeBlock' &&
      nodeB.type.name === 'codeBlock' &&
      !isMermaidCodeBlock(nodeA) &&
      !isMermaidCodeBlock(nodeB) &&
      nodeA.attrs?.language !== nodeB.attrs?.language
    ) {
      const lang =
        typeof nodeB.attrs?.language === 'string' && nodeB.attrs.language.trim()
          ? sanitizePlainText(nodeB.attrs.language, 32)
          : ''
      return {
        label: lang ? `code block (${lang})` : 'code block updated',
        dedupeKey: `code:${change.fromB}`,
        cursorEndB: Math.max(change.toB, change.fromB + nodeB.nodeSize)
      }
    }

    if (
      (nodeA.type.name === 'unknownContainer' || nodeA.type.name === 'unknownTextblock') &&
      nodeB.type.name === nodeA.type.name &&
      nodeA.attrs?.signature !== nodeB.attrs?.signature
    ) {
      const kind = humanizeNodeType(String(nodeB.attrs?.nodeType ?? ''))
      return {
        label: `${kind} updated`,
        dedupeKey: `unknown:${change.fromB}`,
        cursorEndB: Math.max(change.toB, change.fromB + nodeB.nodeSize)
      }
    }
  }

  return null
}

/**
 * Single-pass classification of raw diff spans into visible text changes and
 * deduplicated synthetic block/leaf updates, used by both heading and body quantification.
 */
export function classifyChanges(
  docA: PMNode,
  docB: PMNode,
  changes: readonly TextChangeSpan[]
): ClassifiedChange[] {
  const out: ClassifiedChange[] = []
  const syntheticByKey = new Map<string, Extract<ClassifiedChange, { kind: 'synthetic' }>>()

  const pushSynthetic = (
    change: TextChangeSpan,
    synthetic: { label: string; dedupeKey: string; cursorEndB: number }
  ): void => {
    const existing = syntheticByKey.get(synthetic.dedupeKey)
    if (existing) {
      existing.cursorEndB = Math.max(existing.cursorEndB, synthetic.cursorEndB)
      return
    }
    const entry: Extract<ClassifiedChange, { kind: 'synthetic' }> = {
      kind: 'synthetic',
      fromB: change.fromB,
      cursorEndB: synthetic.cursorEndB,
      label: synthetic.label
    }
    syntheticByKey.set(synthetic.dedupeKey, entry)
    out.push(entry)
  }

  for (const change of changes) {
    const mermaidA = singleMermaidSpan(docA, change.fromA, change.toA)
    const mermaidB = singleMermaidSpan(docB, change.fromB, change.toB)
    if (mermaidA && mermaidB) {
      pushSynthetic(change, {
        label: 'diagram updated',
        dedupeKey: `mermaid:${mermaidB.pos}`,
        cursorEndB: Math.max(change.toB, mermaidB.pos + mermaidB.node.nodeSize)
      })
      continue
    }

    const removed = extractDisplayAndCountText(docA, change.fromA, change.toA)
    const added = extractDisplayAndCountText(docB, change.fromB, change.toB)

    if (removed.display === added.display) {
      const synthetic = describeSameTextChange(docA, docB, change)
      if (synthetic) pushSynthetic(change, synthetic)
      continue
    }

    if (!hasVisibleText(removed.display) && !hasVisibleText(added.display)) continue

    out.push({
      kind: 'text',
      fromB: change.fromB,
      cursorEndB: change.toB,
      removedDisplay: removed.display,
      addedDisplay: added.display,
      removedCountText: removed.countText,
      addedCountText: added.countText
    })
  }

  return out
}
