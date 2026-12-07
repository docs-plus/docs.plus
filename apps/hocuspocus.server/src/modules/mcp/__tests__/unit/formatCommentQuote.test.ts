import { describe, expect, test } from 'bun:test'

import { formatCommentQuote, parseCommentQuote } from '../../domain/formatCommentQuote'

describe('parseCommentQuote & formatCommentQuote', () => {
  test('formats text Comments with line breaks collapsed and control/bidi chars stripped', () => {
    const parsed = parseCommentQuote('text', 'Line one\n\tLine two\u0007 \u202Eright')
    expect(parsed).toEqual({ kind: 'text', content: 'Line one Line two right' })
    expect(formatCommentQuote(parsed)).toBe('comment on: "Line one Line two right"')
  })

  test('caps text quotes at 200 code points without splitting surrogate pairs', () => {
    const longText = '🚀'.repeat(250)
    const parsed = parseCommentQuote('text', longText)
    expect(parsed).toEqual({ kind: 'text', content: '🚀'.repeat(200) })
    expect(formatCommentQuote(parsed)).toBe(`comment on: "${'🚀'.repeat(200)}"`)
  })

  test('formats media Comments without leaking src, html, caption, or preview', () => {
    const parsed = parseCommentQuote('media', 'https://secret.example/img.png')
    expect(parsed).toEqual({ kind: 'media' })
    expect(formatCommentQuote(parsed)).toBe('comment on media')
    expect(Object.keys(parsed!)).toEqual(['kind'])
  })

  test('returns null for malformed, unknown, null, or blank Comment metadata', () => {
    expect(parseCommentQuote(null, 'hello')).toBeNull()
    expect(parseCommentQuote(undefined, undefined)).toBeNull()
    expect(parseCommentQuote('unknown', 'hello')).toBeNull()
    expect(parseCommentQuote('text', null)).toBeNull()
    expect(parseCommentQuote('text', 123)).toBeNull()
    expect(parseCommentQuote('text', '   \n\t  ')).toBeNull()
    expect(formatCommentQuote(null)).toBeNull()
    expect(formatCommentQuote(undefined)).toBeNull()
  })
})
