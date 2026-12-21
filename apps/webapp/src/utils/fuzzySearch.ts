/**
 * Pure, zero-dependency ranked fuzzy matcher and highlight range slicer shared by
 * Command Jump (`Mod+K` / `Mod+Shift+K`) and hyperlink suggestion filtering.
 *
 * Precedence (highest to lowest):
 * 6. Exact (`910–1000`) · 5. Prefix (`782–880`) · 4. Word-start (`650–760`, separators + camelCase)
 * 3. Contiguous substring (`520–630`) · 2. Multi-token all-match (`350–480`)
 * 1. Ordered subsequence (`120–300`, acronym first, then compact bounded by `maxSpan`)
 */

export type MatchRange = [number, number]

export interface HighlightSegment {
  text: string
  matched: boolean
}

export interface FuzzyMatchResult {
  score: number
  ranges: MatchRange[]
}

export interface FuzzySearchField {
  text: string | null | undefined
  /** Non-negative penalty (`0..90`) for secondary fields; keeps tiers strictly separated. */
  penalty?: number
  /** Contributes highlight `ranges` when true (default `false`). */
  highlight?: boolean
  /** Allows ordered-subsequence fallback (default: `Boolean(highlight)`). */
  fuzzy?: boolean
}

export interface FuzzyMatchOptions {
  /** `'compact'` (default) breaks ties by length/offset/density; `'stable'` preserves input order per tier. */
  tieBreak?: 'compact' | 'stable'
}

export interface RankedFuzzyItem<T> {
  item: T
  score: number
  ranges: MatchRange[]
  index: number
}

export interface RankFuzzyItemsOptions<T> extends FuzzyMatchOptions {
  /** Custom comparator; defaults to `b.score - a.score || a.index - b.index`. */
  compare?: (a: RankedFuzzyItem<T>, b: RankedFuzzyItem<T>) => number
}

const WORD_SEPARATOR = /[\s\-_/.,:()[\]·›—]/
const MAX_FIELD_PENALTY = 90
const MAX_MULTI_TOKENS = 24
const MAX_SUBSEQUENCE_QUERY_LEN = 64
const MAX_SUBSEQUENCE_TEXT_LEN = 512

const TIER_EXACT = 1000
const TIER_PREFIX = 880
const TIER_WORD_START = 760
const TIER_SUBSTRING = 630

interface LowerToOrigMap {
  starts: number[]
  ends: number[]
}

interface PreparedField {
  text: string
  lower: string
  lowerToOrig: LowerToOrigMap | null
  penalty: number
  highlight: boolean
  fuzzy: boolean
}

interface CodePointSeq {
  cps: number[]
  starts: number[]
}

const isMidSurrogate = (text: string, index: number): boolean =>
  index > 0 &&
  index < text.length &&
  text.charCodeAt(index) >= 0xdc00 &&
  text.charCodeAt(index) <= 0xdfff &&
  text.charCodeAt(index - 1) >= 0xd800 &&
  text.charCodeAt(index - 1) <= 0xdbff

const clampPenalty = (penalty?: number): number =>
  typeof penalty === 'number' && Number.isFinite(penalty)
    ? Math.max(0, Math.min(MAX_FIELD_PENALTY, penalty))
    : 0

function buildLowerToOrigMap(text: string, expectedLowerLen: number): LowerToOrigMap | null {
  const starts: number[] = []
  const ends: number[] = []
  for (let i = 0; i < text.length;) {
    const step = text.codePointAt(i)! > 0xffff ? 2 : 1
    const folded = text.slice(i, i + step).toLowerCase()
    for (let j = 0; j < folded.length; j += 1) {
      starts.push(i)
      ends.push(i + step)
    }
    i += step
  }
  return starts.length === expectedLowerLen ? { starts, ends } : null
}

function mapRangeToOriginal(field: PreparedField, start: number, end: number): MatchRange {
  if (!field.lowerToOrig || end <= start) return [start, end]
  const { starts, ends } = field.lowerToOrig
  const s = Math.max(0, Math.min(starts.length - 1, start))
  const last = Math.max(s, Math.min(ends.length - 1, end - 1))
  return [starts[s], ends[last]]
}

function toCodePoints(str: string): CodePointSeq {
  const cps: number[] = []
  const starts: number[] = []
  for (let i = 0; i < str.length;) {
    const cp = str.codePointAt(i)!
    cps.push(cp)
    starts.push(i)
    i += cp > 0xffff ? 2 : 1
  }
  return { cps, starts }
}

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true
  const prev = text[index - 1]
  const curr = text[index]
  if (WORD_SEPARATOR.test(prev)) return true
  return (
    ((prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9')) && curr >= 'A' && curr <= 'Z'
  )
}

function isLowerWordStart(field: PreparedField, lowerIndex: number): boolean {
  if (lowerIndex === 0) return true
  if (!field.lowerToOrig) return isWordStart(field.text, lowerIndex)
  const origIdx = field.lowerToOrig.starts[lowerIndex]
  if (origIdx === undefined || field.lowerToOrig.starts[lowerIndex - 1] === origIdx) return false
  return isWordStart(field.text, origIdx)
}

function findWordBoundaryIndex(field: PreparedField, needle: string): number {
  let pos = field.lower.indexOf(needle)
  while (pos !== -1) {
    if (isLowerWordStart(field, pos)) return pos
    pos = field.lower.indexOf(needle, pos + 1)
  }
  return -1
}

/** Sorts and merges overlapping/adjacent `[start, end)` ranges without mutating inputs. */
export function mergeMatchRanges(ranges: readonly MatchRange[]): MatchRange[] {
  const valid: MatchRange[] = []
  for (const [start, end] of ranges) {
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) valid.push([start, end])
  }
  if (valid.length <= 1) return valid

  valid.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: MatchRange[] = [[valid[0][0], valid[0][1]]]
  for (let i = 1; i < valid.length; i += 1) {
    const [start, end] = valid[i]
    const prev = merged[merged.length - 1]
    if (start <= prev[1]) prev[1] = Math.max(prev[1], end)
    else merged.push([start, end])
  }
  return merged
}

/** Splits `text` into plain and matched segments, keeping UTF-16 surrogate pairs atomic. */
export function sliceHighlightSegments(
  text: string,
  ranges?: readonly MatchRange[]
): HighlightSegment[] {
  if (!text) return []
  if (!ranges || ranges.length === 0) return [{ text, matched: false }]

  const len = text.length
  const clamped: MatchRange[] = []
  for (const [rawStart, rawEnd] of ranges) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue
    let start = Math.max(0, Math.min(len, Math.floor(rawStart)))
    let end = Math.max(0, Math.min(len, Math.floor(rawEnd)))
    if (isMidSurrogate(text, start)) start -= 1
    if (isMidSurrogate(text, end)) end += 1
    if (end > start) clamped.push([start, end])
  }

  const merged = mergeMatchRanges(clamped)
  if (merged.length === 0) return [{ text, matched: false }]

  const segments: HighlightSegment[] = []
  let cursor = 0
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), matched: false })
    segments.push({ text: text.slice(start, end), matched: true })
    cursor = end
  }
  if (cursor < len) segments.push({ text: text.slice(cursor), matched: false })
  return segments
}

function canMatchSubsequence(lower: string, needleCps: readonly number[]): boolean {
  let cursor = 0
  const len = lower.length
  for (const target of needleCps) {
    let found = false
    while (cursor < len) {
      const cp = lower.codePointAt(cursor)!
      cursor += cp > 0xffff ? 2 : 1
      if (cp === target) {
        found = true
        break
      }
    }
    if (!found) return false
  }
  return true
}

function finalizeSubsequence(
  field: PreparedField,
  textSeq: CodePointSeq,
  indices: readonly number[],
  primaryScore: number,
  stable: boolean
): FuzzyMatchResult {
  const ranges = mergeMatchRanges(
    indices.map((ci) => {
      const start = textSeq.starts[ci]
      return mapRangeToOriginal(field, start, start + (textSeq.cps[ci] > 0xffff ? 2 : 1))
    })
  )
  const { penalty } = field
  const score =
    penalty === 0
      ? primaryScore
      : stable
        ? Math.min(199, Math.max(120, 200 - Math.round(penalty * 0.5)))
        : Math.max(120, Math.round(primaryScore - 105 - penalty * 0.5))
  return { score, ranges }
}

function matchSubsequence(
  field: PreparedField,
  needleCps: readonly number[],
  stable: boolean
): FuzzyMatchResult | null {
  const { lower } = field
  const nLen = needleCps.length
  if (
    nLen < 2 ||
    nLen > MAX_SUBSEQUENCE_QUERY_LEN ||
    lower.length < nLen ||
    lower.length > MAX_SUBSEQUENCE_TEXT_LEN ||
    !canMatchSubsequence(lower, needleCps)
  ) {
    return null
  }

  const textSeq = toCodePoints(lower)
  const textCps = textSeq.cps
  if (nLen > textCps.length) return null

  // 1. Word-start acronym pass (e.g. `sg` -> `Setup Guide`, `cch` -> `camelCaseHelper`).
  const wordStarts: number[] = []
  for (let ci = 0; ci < textCps.length; ci += 1) {
    const utf16Start = textSeq.starts[ci]
    if (isLowerWordStart(field, utf16Start) && !WORD_SEPARATOR.test(lower[utf16Start])) {
      wordStarts.push(ci)
    }
  }
  const acronymIndices: number[] = []
  let wi = 0
  for (const target of needleCps) {
    while (wi < wordStarts.length && textCps[wordStarts[wi]] !== target) wi += 1
    if (wi >= wordStarts.length) break
    acronymIndices.push(wordStarts[wi])
    wi += 1
  }
  if (acronymIndices.length === nLen) {
    const primary = stable
      ? 250
      : 260 + Math.min(40, Math.round((nLen / Math.max(wordStarts.length, 1)) * 40))
    return finalizeSubsequence(field, textSeq, acronymIndices, primary, stable)
  }

  // 2. Bounded compact subsequence pass guarded by `maxSpan` anti-noise.
  const maxSpan = Math.max(nLen * 2 + 2, 8)
  const firstCp = needleCps[0]
  let bestIndices: number[] | null = null
  let bestSpan = Infinity
  let bestWordStarts = 0
  let bestContiguous = 0

  for (let start = 0; start <= textCps.length - nLen; start += 1) {
    if (textCps[start] !== firstCp) continue
    const maxEnd = Math.min(textCps.length, start + Math.min(maxSpan, bestSpan - 1))
    const indices = [start]
    let cursor = start + 1
    let wordStartHits = isLowerWordStart(field, textSeq.starts[start]) ? 1 : 0
    let contiguous = 0
    let matchedAll = true

    for (let ni = 1; ni < nLen; ni += 1) {
      let p = cursor
      while (p < maxEnd && textCps[p] !== needleCps[ni]) p += 1
      if (p >= maxEnd) {
        matchedAll = false
        break
      }
      if (p === cursor) contiguous += 1
      if (isLowerWordStart(field, textSeq.starts[p])) wordStartHits += 1
      indices.push(p)
      cursor = p + 1
    }

    const span = indices[nLen - 1] - start + 1
    if (matchedAll && span <= maxSpan && span < bestSpan) {
      bestSpan = span
      bestIndices = indices
      bestWordStarts = wordStartHits
      bestContiguous = contiguous
    }
  }

  if (!bestIndices) return null
  const primary = stable
    ? 250
    : 200 +
      Math.min(55, bestWordStarts * 10 + bestContiguous * 6 + Math.round((nLen / bestSpan) * 25))
  return finalizeSubsequence(field, textSeq, bestIndices, primary, stable)
}

function scoreDirectField(
  field: PreparedField,
  needle: string,
  stable: boolean
): FuzzyMatchResult | null {
  const { text, lower, penalty } = field
  if (lower === needle) return { score: TIER_EXACT - penalty, ranges: [[0, text.length]] }
  if (lower.startsWith(needle)) {
    const delta = stable ? 0 : Math.min(text.length, 80) * 0.1
    return {
      score: TIER_PREFIX - penalty - delta,
      ranges: [mapRangeToOriginal(field, 0, needle.length)]
    }
  }
  const wbIdx = findWordBoundaryIndex(field, needle)
  if (wbIdx !== -1) {
    const delta = stable ? 0 : Math.min(wbIdx, 80) * 0.25
    return {
      score: TIER_WORD_START - penalty - delta,
      ranges: [mapRangeToOriginal(field, wbIdx, wbIdx + needle.length)]
    }
  }
  const subIdx = lower.indexOf(needle)
  if (subIdx !== -1) {
    const delta = stable ? 0 : Math.min(subIdx, 80) * 0.25
    return {
      score: TIER_SUBSTRING - penalty - delta,
      ranges: [mapRangeToOriginal(field, subIdx, subIdx + needle.length)]
    }
  }
  return null
}

function scoreBestField(
  fields: readonly PreparedField[],
  scoreField: (field: PreparedField) => FuzzyMatchResult | null
): FuzzyMatchResult | null {
  let best: { score: number; highlight: boolean; ranges: MatchRange[] } | null = null
  let bestPrimary: { score: number; ranges: MatchRange[] } | null = null
  for (const field of fields) {
    const hit = scoreField(field)
    if (!hit) continue
    if (field.highlight && (!bestPrimary || hit.score > bestPrimary.score)) {
      bestPrimary = { score: hit.score, ranges: hit.ranges }
    }
    if (!best || hit.score > best.score) {
      best = { score: hit.score, highlight: field.highlight, ranges: hit.ranges }
    }
  }
  return best
    ? { score: best.score, ranges: best.highlight ? best.ranges : (bestPrimary?.ranges ?? []) }
    : null
}

function prepareFields(fields: readonly FuzzySearchField[]): PreparedField[] {
  const prepared: PreparedField[] = []
  for (const f of fields) {
    if (!f.text) continue
    const highlight = Boolean(f.highlight)
    // Trim secondary fields while preserving primary highlight offsets.
    const text = highlight ? f.text : f.text.trim()
    if (!text) continue
    const lower = text.toLowerCase()
    prepared.push({
      text,
      lower,
      lowerToOrig: lower.length !== text.length ? buildLowerToOrigMap(text, lower.length) : null,
      penalty: clampPenalty(f.penalty),
      highlight,
      fuzzy: f.fuzzy ?? highlight
    })
  }
  return prepared
}

function scoreMultiToken(
  fields: readonly PreparedField[],
  tokens: readonly string[],
  stable: boolean
): FuzzyMatchResult | null {
  if (tokens.length < 2 || tokens.length > MAX_MULTI_TOKENS) return null

  const highlightRanges: MatchRange[] = []
  let tokenScoreSum = 0
  let maxSecondaryPenalty = 0
  let usedSecondary = false

  for (const token of tokens) {
    let bestTokenScore = -1
    let bestHighlightRange: MatchRange | null = null
    let matchedSecondaryPenalty = 0
    let matchedPrimary = false

    for (const field of fields) {
      const wbIdx = findWordBoundaryIndex(field, token)
      const matchIdx = wbIdx !== -1 ? wbIdx : field.lower.indexOf(token)
      if (matchIdx === -1) continue

      const isWordBoundary = wbIdx !== -1
      const candidateScore = field.highlight
        ? isWordBoundary
          ? 480
          : 440
        : (isWordBoundary ? 410 : 390) - field.penalty * 0.4

      if (candidateScore > bestTokenScore) {
        bestTokenScore = candidateScore
        bestHighlightRange = field.highlight
          ? mapRangeToOriginal(field, matchIdx, matchIdx + token.length)
          : null
        matchedPrimary = field.highlight
        matchedSecondaryPenalty = field.highlight ? 0 : field.penalty
      }
      if (field.highlight && isWordBoundary) break
    }

    if (bestTokenScore < 0) return null
    if (bestHighlightRange) highlightRanges.push(bestHighlightRange)
    if (!matchedPrimary) {
      usedSecondary = true
      maxSecondaryPenalty = Math.max(maxSecondaryPenalty, matchedSecondaryPenalty)
    }
    tokenScoreSum += bestTokenScore
  }

  const score = stable
    ? usedSecondary
      ? 450 - Math.round(maxSecondaryPenalty * 0.5)
      : 450
    : Math.round(tokenScoreSum / tokens.length)

  return { score, ranges: mergeMatchRanges(highlightRanges) }
}

/** Scores `query` across weighted fields; `ranges` only contains offsets from `highlight: true` fields. */
export function scoreMultiFieldMatch(
  query: string,
  fields: readonly FuzzySearchField[],
  options?: FuzzyMatchOptions
): FuzzyMatchResult | null {
  const q = query.trim().toLowerCase()
  if (!q) return { score: 0, ranges: [] }

  const prepared = prepareFields(fields)
  if (prepared.length === 0) return null
  const stable = options?.tieBreak === 'stable'

  const direct = scoreBestField(prepared, (field) => scoreDirectField(field, q, stable))
  if (direct) return direct

  const rawTokens = q.split(/\s+/).filter(Boolean)
  if (rawTokens.length > 1) {
    const multiHit = scoreMultiToken(prepared, Array.from(new Set(rawTokens)), stable)
    if (multiHit) return multiHit
  }

  const compact = q.replace(/\s+/g, '')
  if (compact.length >= 2) {
    const needleCps = toCodePoints(compact).cps
    if (needleCps.length >= 2) {
      const fuzzy = scoreBestField(prepared, (field) =>
        field.fuzzy ? matchSubsequence(field, needleCps, stable) : null
      )
      if (fuzzy) return fuzzy
    }
  }
  return null
}

/** Convenience wrapper for matching `query` against a single highlighted text string. */
export const scoreFuzzyText = (
  query: string,
  text: string,
  options?: FuzzyMatchOptions
): FuzzyMatchResult | null =>
  scoreMultiFieldMatch(query, [{ text, penalty: 0, highlight: true, fuzzy: true }], options)

/** Scores, filters, and ranks `items` against `query`, preserving input order on ties by default. */
export function rankFuzzyItems<T>(
  items: readonly T[],
  query: string,
  getFields: (item: T) => readonly FuzzySearchField[],
  options?: RankFuzzyItemsOptions<T>
): RankedFuzzyItem<T>[] {
  const scored: RankedFuzzyItem<T>[] = []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    const hit = scoreMultiFieldMatch(query, getFields(item), options)
    if (hit) scored.push({ item, score: hit.score, ranges: hit.ranges, index: i })
  }
  scored.sort(options?.compare ?? ((a, b) => b.score - a.score || a.index - b.index))
  return scored
}
