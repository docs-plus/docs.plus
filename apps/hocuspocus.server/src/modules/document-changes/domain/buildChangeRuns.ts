import type { Node as PMNode } from '@tiptap/pm/model'

import {
  countCodePoints,
  hasVisibleText,
  sanitizePlainText,
  sliceCodePoints
} from '../../../lib/sanitizePlainText'
import type { ClassifiedChange, SectionChangeRun } from '../types'
import { EXCERPT_MAX_CHARS } from '../types'
import { extractReadableText } from './extractReadableText'

const MAX_CONTEXT_CHARS = 800
const MAX_TOKEN_SNAP_CHARS = 24
const MAX_TOKEN_TAIL_CHARS = 32

const LEFT_TOKEN_RE = /(?:[\p{Sc}]?[\p{L}\p{N}][\p{L}\p{N}_./-]*|[\p{Sc}])$/u
const TOKEN_SUFFIX_RE = /^((?:[\p{L}\p{N}]|[_./-](?=[\p{L}\p{N}]))*)(.*)$/u
const ENDS_WITH_TOKEN_CHAR_RE = /[\p{L}\p{N}]$/u
const STARTS_WITH_TOKEN_CHAR_RE = /^[\p{L}\p{N}]/u
const TRAILING_TOKEN_CHARS_RE = /[\p{L}\p{N}]+$/u

/**
 * Caps a run by code points on a word boundary with `…` when it exceeds `room`.
 * Hard-cuts spaceless tokens (URLs, CJK) without splitting surrogate pairs.
 */
function truncateWords(raw: string, room: number, keepTrailOnCut: boolean): string {
  if (room <= 0) return ''
  const lead = raw.startsWith(' ') ? ' ' : ''
  const trail = raw.endsWith(' ') ? ' ' : ''
  const core = sanitizePlainText(raw, room + 2)
  if (!core) return ''

  const coreCount = countCodePoints(core)
  if (lead.length + coreCount <= room) {
    const keepTrail = lead.length + coreCount + trail.length <= room ? trail : ''
    return `${lead}${core}${keepTrail}`
  }

  const outTrail = keepTrailOnCut ? trail : ''
  const bodyMax = room - lead.length - outTrail.length - 1
  if (bodyMax <= 0) {
    const coreRoom = room - lead.length
    if (coreRoom <= 0) return ''
    const { text: sliced } = sliceCodePoints(core, coreRoom)
    return sliced ? `${lead}${sliced}` : ''
  }

  const { text: head, nextIndex } = sliceCodePoints(core, bodyMax)
  const nextChar = core[nextIndex]
  let cut = head
  if (nextChar !== ' ') {
    const lastSpace = head.lastIndexOf(' ')
    if (lastSpace >= Math.floor(head.length * 0.5)) {
      cut = head.slice(0, lastSpace).trimEnd()
    }
  }
  return `${lead}${cut || head}…${outTrail}`
}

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

/** The words just before a change, from the sentence start or a clean word boundary. */
function contextBefore(text: string): { text: string; elided: boolean; midSentence: boolean } {
  const sliced = text.length > 100
  let sliceStart = sliced ? text.length - 100 : 0
  if (sliceStart > 0) {
    const code = text.charCodeAt(sliceStart)
    if (code >= 0xdc00 && code <= 0xdfff) sliceStart += 1
  }
  const tail = sliced ? text.slice(sliceStart) : text
  const breakAt = Math.max(
    tail.lastIndexOf('. '),
    tail.lastIndexOf('! '),
    tail.lastIndexOf('? '),
    tail.lastIndexOf('\n')
  )
  if (breakAt >= 0) {
    return { text: tail.slice(breakAt + 1).replace(/^\s+/, ''), elided: true, midSentence: false }
  }
  if (sliced) {
    const prevChar = text[sliceStart - 1] ?? ' '
    let trimmed = tail.replace(/^\s+/, '')
    if (!/\s/.test(prevChar) && tail.length > 0 && !/\s/.test(tail[0])) {
      const firstSpace = tail.search(/\s/)
      if (firstSpace >= 0) {
        trimmed = tail.slice(firstSpace).replace(/^\s+/, '')
      }
    }
    return { text: trimmed, elided: true, midSentence: true }
  }
  return { text: tail, elided: false, midSentence: false }
}

/**
 * Context shares the budget; every edit keeps at least an excerpt, so a long
 * early edit cannot hide a later one. `maxChars` lets whole-section previews use
 * a tighter cap than multi-edit sections.
 */
export function capRuns(
  runs: SectionChangeRun[],
  maxChars: number = MAX_CONTEXT_CHARS
): SectionChangeRun[] {
  let left = maxChars
  const editFloor = Math.min(EXCERPT_MAX_CHARS, maxChars)
  const out: SectionChangeRun[] = []
  for (const run of runs) {
    if (run.kind === 'gap') {
      pushGap(out)
      continue
    }
    const room = run.kind === 'same' ? left : Math.max(left, editFloor)
    if (room <= 0) {
      pushGap(out)
      continue
    }
    const text = truncateWords(run.text, room, run.kind === 'same')
    if (!text) continue
    out.push({ kind: run.kind, text })
    left = Math.max(0, left - countCodePoints(text))
  }
  if (out.at(-1)?.kind === 'gap') out.pop()
  for (let i = 1; i < out.length; i += 1) {
    const prev = out[i - 1]
    const curr = out[i]
    if (curr.kind === 'gap') {
      if (prev.kind === 'same') {
        out[i - 1] = { ...prev, text: prev.text.replace(/[\s…]+$/, '') }
      } else if (prev.text.endsWith(' ')) {
        out[i - 1] = { ...prev, text: prev.text.trimEnd() }
      }
      continue
    }
    if (prev.kind === 'gap') {
      if (curr.text.startsWith(' ')) out[i] = { ...curr, text: curr.text.trimStart() }
      continue
    }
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

  const compact: SectionChangeRun[] = []
  for (const run of out) {
    if (run.kind === 'gap') {
      pushGap(compact)
    } else if (run.text.length > 0) {
      compact.push(run)
    }
  }
  while (compact.length > 0) {
    const first = compact[0]
    if (first.kind === 'gap') {
      compact.shift()
      continue
    }
    const trimmed = first.text.trimStart()
    if (!trimmed) {
      compact.shift()
      continue
    }
    compact[0] = { ...first, text: trimmed }
    break
  }
  while (compact.length > 0) {
    const lastIndex = compact.length - 1
    const last = compact[lastIndex]
    if (last.kind === 'gap') {
      compact.pop()
      continue
    }
    const trimmed = last.text.trimEnd()
    if (!trimmed) {
      compact.pop()
      continue
    }
    compact[lastIndex] = { ...last, text: trimmed }
    break
  }
  return compact
}

/**
 * Returns the surrogate-safe remainder of the current non-whitespace token right after an
 * edit inside one textblock, stopping before a sibling edit's word prefix in the same token.
 */
function tokenTailAfter(docB: PMNode, pos: number, limitPos: number): string {
  const clamped = Math.max(0, Math.min(pos, docB.content.size))
  const $pos = docB.resolve(clamped)
  if (!$pos.parent.isTextblock) return ''
  const blockEnd = $pos.end()
  const nextIsInSameBlock = limitPos < blockEnd
  const end = Math.min(blockEnd, limitPos, clamped + MAX_TOKEN_TAIL_CHARS * 2 + 2)
  if (end <= clamped) return ''
  const slice = extractReadableText(docB, clamped, end, {
    blockSeparator: '\n',
    cellSeparator: '\n'
  })
  const match = slice.match(/^[^\s\n]+/)
  if (!match) return ''

  let token = match[0]
  // When another edit sits inside the exact same non-whitespace token (e.g. `100-200` -> `150-250`
  // or `foo1-bar1` -> `foo2-bar2`), leave the sibling edit's leading word chars untouched.
  if (nextIsInSameBlock && clamped + token.length >= limitPos) {
    token = token.replace(TRAILING_TOKEN_CHARS_RE, '')
    if (!token) return ''
  }

  let safe = sliceCodePoints(token, MAX_TOKEN_TAIL_CHARS).text
  // Guard against landing `clamped + safe.length` mid-surrogate on UTF-16 block slicing.
  if (safe.length > 0) {
    const lastCode = safe.charCodeAt(safe.length - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) safe = safe.slice(0, -1)
  }
  return safe
}

export function runsAround(
  docB: PMNode,
  classified: readonly ClassifiedChange[]
): SectionChangeRun[] {
  const runs: SectionChangeRun[] = []
  let cursor = 0
  let prevSynthetic = false

  for (let idx = 0; idx < classified.length; idx += 1) {
    const entry = classified[idx]
    const nextFromB = idx + 1 < classified.length ? classified[idx + 1].fromB : docB.content.size
    const isSynthetic = entry.kind === 'synthetic'
    let removed = isSynthetic ? '' : entry.removedDisplay
    let added = isSynthetic ? entry.label : entry.addedDisplay

    const rawGap = extractReadableText(docB, cursor, entry.fromB, {
      blockSeparator: '\n',
      cellSeparator: ' | '
    })
    // A whole-block edit starts at a top-level boundary (depth 0), separated from
    // prior paragraphs by a block break so it does not borrow the previous paragraph as sentence context.
    const gap = rawGap.length > 0 && docB.resolve(entry.fromB).depth === 0 ? `${rawGap}\n` : rawGap
    const ctx = contextBefore(gap)
    let before = !ctx.elided && runs.length > 0 ? ctx.text : ctx.text.replace(/^\s+/, '')
    // Separate distinct edits when intervening text was elided, when crossing a block break,
    // or when a synthetic block label sits adjacent to another edit with no shared sentence context.
    if (
      gap.trim().length > before.trim().length ||
      (runs.length > 0 && gap.includes('\n')) ||
      ((isSynthetic || prevSynthetic) && before.length === 0 && runs.length > 0)
    ) {
      pushGap(runs)
    }

    // Preserve a single non-elided space after a previous trailing-punctuation `same` run
    // (e.g. `one [-old-] {+new+}, [-two-] {+three+}`) before cleanRun drops whitespace-only gaps.
    if (!ctx.elided && before.length > 0 && !hasVisibleText(before)) {
      const last = runs.at(-1)
      if (last && last.kind === 'same' && !last.text.endsWith(' ')) {
        last.text = `${last.text} `
      }
      before = ''
    }

    // Complete a split word/number token right after a mid-token text edit (e.g. £120 -> £180
    // or [Project idea] -> [Project pitch]) so trailing digits or brackets are never dropped.
    let tailAfter = ''
    let consumedTail = 0
    if (
      !isSynthetic &&
      !/\s$/.test(removed) &&
      !/\s$/.test(added) &&
      (removed.length > 0 || added.length > 0)
    ) {
      tailAfter = tokenTailAfter(docB, entry.cursorEndB, nextFromB)
      consumedTail = tailAfter.length
    }

    // Snap glued word/number fragments (e.g. `£1` + `2`/`8` + `0` -> `£120`/`£180`) into whole
    // tokens so mid-number or mid-word edits never read as a different value.
    if (!isSynthetic && (removed.length > 0 || added.length > 0)) {
      const leftGlued =
        before.length > 0 && !/\s$/.test(before) && !/^\s/.test(removed) && !/^\s/.test(added)
      const leftMatch = leftGlued ? before.match(LEFT_TOKEN_RE) : null
      const prefix =
        leftMatch && countCodePoints(leftMatch[0]) <= MAX_TOKEN_SNAP_CHARS ? leftMatch[0] : ''
      const suffixMatch = tailAfter ? tailAfter.match(TOKEN_SUFFIX_RE) : null
      const canSnapSuffix = Boolean(
        suffixMatch && countCodePoints(suffixMatch[1]) <= MAX_TOKEN_SNAP_CHARS
      )
      const wordSuffix = canSnapSuffix ? suffixMatch![1] : ''
      const restTail = canSnapSuffix ? suffixMatch![2] : tailAfter

      const hasTokenGlue =
        (prefix.length > 0 && ENDS_WITH_TOKEN_CHAR_RE.test(prefix)) ||
        (wordSuffix.length > 0 && STARTS_WITH_TOKEN_CHAR_RE.test(wordSuffix))

      if (hasTokenGlue) {
        if (prefix) before = before.slice(0, before.length - prefix.length)
        removed = `${prefix}${removed}${wordSuffix}`
        added = `${prefix}${added}${wordSuffix}`
        tailAfter = restTail
      }
    }

    if (before) {
      const leadBefore = runs.length === 0 && ctx.midSentence ? `… ${before}` : before
      pushRun(runs, 'same', leadBefore)
    }
    pushRun(runs, 'removed', removed)
    pushRun(runs, 'added', added)
    if (tailAfter) {
      pushRun(runs, 'same', tailAfter)
    }
    cursor = Math.max(cursor, entry.cursorEndB + consumedTail)
    prevSynthetic = isSynthetic
  }
  return capRuns(runs)
}
