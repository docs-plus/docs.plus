import type { CappedLines } from '../types'

/**
 * Keeps a forward prefix of `lines` within `maxChars`.
 * When `maxChars > 0` and line 0 is too long, slices line 0 safely.
 * This keeps callers from printing `0 of M`.
 */
export const capLines = (lines: readonly string[], maxChars: number): CappedLines => {
  if (lines.length === 0) return { lines: [], kept: 0, total: 0, truncated: false }
  const limit = Math.max(0, maxChars)
  if (limit <= 0) {
    return { lines: [], kept: 0, total: lines.length, truncated: lines.length > 0 }
  }
  const kept: string[] = []
  let size = 0

  for (const line of lines) {
    const needed = kept.length === 0 ? line.length : line.length + 1
    if (size + needed > limit) break
    kept.push(line)
    size += needed
  }

  if (kept.length === 0) {
    const first = lines[0]!
    let end = Math.min(limit, first.length)
    if (end > 0 && end < first.length) {
      const code = first.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    return { lines: [first.slice(0, end)], kept: 1, total: lines.length, truncated: true }
  }

  return {
    lines: kept,
    kept: kept.length,
    total: lines.length,
    truncated: kept.length < lines.length
  }
}
