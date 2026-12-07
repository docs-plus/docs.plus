import { describe, expect, test } from 'bun:test'

import { capLines } from '../../domain/capLines'

describe('capLines', () => {
  test('returns empty and short lists unchanged without truncation', () => {
    expect(capLines([], 100)).toEqual({ lines: [], kept: 0, total: 0, truncated: false })
    expect(capLines(['alpha', 'beta'], 10)).toEqual({
      lines: ['alpha', 'beta'],
      kept: 2,
      total: 2,
      truncated: false
    })
  })

  test('walks forward from the first line and stops before exceeding maxChars', () => {
    const res = capLines(['first', 'second', 'third'], 12)
    expect(res).toEqual({
      lines: ['first', 'second'],
      kept: 2,
      total: 3,
      truncated: true
    })
    expect(res.lines.join('\n').length).toBeLessThanOrEqual(12)
  })

  test('guards kept === 0 by slicing an overlong first line instead of returning 0 of M', () => {
    const longLine = 'a'.repeat(50)
    const res = capLines([longLine, 'second', 'third'], 20)
    expect(res.kept).toBe(1)
    expect(res.total).toBe(3)
    expect(res.truncated).toBe(true)
    expect(res.lines).toEqual(['a'.repeat(20)])

    // Never splits a trailing UTF-16 surrogate pair at the slice boundary.
    const emojiLine = 'x'.repeat(9) + '🚀' + 'y'.repeat(10)
    const emojiRes = capLines([emojiLine], 10)
    expect(emojiRes.kept).toBe(1)
    expect(emojiRes.truncated).toBe(true)
    expect(emojiRes.lines).toEqual(['x'.repeat(9)])
  })

  test('returns empty lines and kept 0 when maxChars is zero or negative', () => {
    expect(capLines(['alpha', 'beta'], 0)).toEqual({
      lines: [],
      kept: 0,
      total: 2,
      truncated: true
    })
    expect(capLines(['alpha'], -5)).toEqual({
      lines: [],
      kept: 0,
      total: 1,
      truncated: true
    })
    expect(capLines([], 0)).toEqual({
      lines: [],
      kept: 0,
      total: 0,
      truncated: false
    })
  })
})
