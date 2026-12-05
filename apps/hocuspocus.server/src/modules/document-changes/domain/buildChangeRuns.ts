import type { Node as PMNode } from '@tiptap/pm/model'

import { hasVisibleText, sanitizePlainText } from '../../../lib/sanitizePlainText'
import type { ClassifiedChange, SectionChangeRun } from '../types'
import { EXCERPT_MAX_CHARS } from '../types'
import { extractReadableText } from './extractReadableText'

const MAX_CONTEXT_CHARS = 800

function cleanRun(text: string): string {
  if (!hasVisibleText(text)) return ''
  const flat = text.replace(/\s+/g, ' ')
  const lead = flat.startsWith(' ') ? ' ' : ''
  const trail = flat.endsWith(' ') ? ' ' : ''
  const core = flat.trim()
  return `${lead}${core}${trail}`
}

function pushGap(runs: SectionChangeRun[]): void {
  if (runs.length > 0 && runs[runs.length - 1]?.kind !== 'gap') runs.push({ kind: 'gap', text: '' })
}

function pushRun(runs: SectionChangeRun[], kind: SectionChangeRun['kind'], text: string): void {
  const clean = cleanRun(text)
  if (!clean) return
  const last = runs[runs.length - 1]
  if (last && last.kind === kind) {
    const gap = last.text.endsWith(' ') || clean.startsWith(' ') ? '' : ' '
    last.text = `${last.text}${gap}${clean}`
    return
  }
  runs.push({ kind, text: clean })
}

/** The words just before a change, from the start of that sentence. */
function contextBefore(text: string): { text: string; elided: boolean } {
  const sliced = text.length > 100
  const tail = sliced ? text.slice(-100) : text
  const breakAt = Math.max(
    tail.lastIndexOf('. '),
    tail.lastIndexOf('! '),
    tail.lastIndexOf('? '),
    tail.lastIndexOf('\n')
  )
  if (breakAt >= 0) {
    return { text: tail.slice(breakAt + 1).replace(/^\s+/, ''), elided: true }
  }
  if (sliced) {
    return { text: tail.replace(/^\s+/, ''), elided: true }
  }
  return { text: tail, elided: false }
}

/**
 * Context shares the budget; every edit keeps at least an excerpt, so a long
 * early edit cannot hide a later one. One section can therefore outgrow the
 * budget, and the mail fit is what bounds the whole message.
 */
export function capRuns(runs: SectionChangeRun[]): SectionChangeRun[] {
  let left = MAX_CONTEXT_CHARS
  const out: SectionChangeRun[] = []
  for (const run of runs) {
    if (run.kind === 'gap') {
      pushGap(out)
      continue
    }
    const room = run.kind === 'same' ? left : Math.max(left, EXCERPT_MAX_CHARS)
    if (room <= 0) {
      pushGap(out)
      continue
    }
    const lead = run.text.startsWith(' ') ? ' ' : ''
    const trail = run.text.endsWith(' ') ? ' ' : ''
    const core = sanitizePlainText(run.text, room)
    const text = core ? `${lead}${core}${trail}`.slice(0, room) : ''
    if (!text) continue
    out.push({ kind: run.kind, text })
    left = Math.max(0, left - text.length)
  }
  if (out.at(-1)?.kind === 'gap') out.pop()
  for (let i = 1; i < out.length; i += 1) {
    const prev = out[i - 1]
    const curr = out[i]
    if (!prev.text.endsWith(' ') || !curr.text.startsWith(' ')) continue
    if (prev.kind === 'removed' && curr.kind === 'added') {
      out[i - 1] = { ...prev, text: prev.text.trimEnd() }
      out[i] = { ...curr, text: curr.text.trimStart() }
    } else if (prev.kind === 'same' && (curr.kind === 'added' || curr.kind === 'removed')) {
      out[i] = { ...curr, text: curr.text.trimStart() }
    } else if ((prev.kind === 'added' || prev.kind === 'removed') && curr.kind === 'same') {
      out[i - 1] = { ...prev, text: prev.text.trimEnd() }
    }
  }
  if (out.length > 0 && out[0].kind !== 'gap') {
    out[0] = { ...out[0], text: out[0].text.trimStart() }
  }
  const lastIndex = out.length - 1
  if (lastIndex >= 0 && out[lastIndex].kind !== 'gap') {
    out[lastIndex] = { ...out[lastIndex], text: out[lastIndex].text.trimEnd() }
  }
  return out
}

export function runsAround(
  docB: PMNode,
  classified: readonly ClassifiedChange[]
): SectionChangeRun[] {
  const runs: SectionChangeRun[] = []
  let cursor = 0
  let prevSynthetic = false

  for (const entry of classified) {
    const isSynthetic = entry.kind === 'synthetic'
    const removed = isSynthetic ? '' : entry.removedDisplay
    const added = isSynthetic ? entry.label : entry.addedDisplay

    const rawGap = extractReadableText(docB, cursor, entry.fromB, {
      blockSeparator: '\n',
      cellSeparator: ' | ',
      useLeafWords: false
    })
    // A whole-block edit starts at a top-level boundary (depth 0), separated from
    // prior paragraphs by a block break so it does not borrow the previous paragraph as sentence context.
    const gap = rawGap.length > 0 && docB.resolve(entry.fromB).depth === 0 ? `${rawGap}\n` : rawGap
    const ctx = contextBefore(gap)
    const before = !ctx.elided && runs.length > 0 ? ctx.text : ctx.text.replace(/^\s+/, '')
    // Separate distinct edits when intervening text was elided, when crossing a block break,
    // or when a synthetic block label sits adjacent to another edit with no shared sentence context.
    if (
      gap.trim().length > before.trim().length ||
      (runs.length > 0 && gap.includes('\n')) ||
      ((isSynthetic || prevSynthetic) && before.length === 0 && runs.length > 0)
    ) {
      pushGap(runs)
    }
    if (before) pushRun(runs, 'same', before)
    pushRun(runs, 'removed', removed)
    pushRun(runs, 'added', added)
    cursor = Math.max(cursor, entry.cursorEndB)
    prevSynthetic = isSynthetic
  }
  return capRuns(runs)
}
