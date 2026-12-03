import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { isSafeMediaSrc } from '../mediaUrl'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)
const BANNED_NON_DATA = new Set(['javascript:', 'vbscript:', 'file:', 'blob:'])

const controlCharArb = fc.integer({ min: 0, max: 0x20 }).map((n) => String.fromCharCode(n))

const injectControls = (text: string, controls: string[]): string => {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    if (i < controls.length) out += controls[i]
    out += text[i]
  }
  return out
}

const randomCaseArb = (word: string): fc.Arbitrary<string> =>
  fc.array(fc.boolean(), { minLength: word.length, maxLength: word.length }).map((flags) =>
    word
      .split('')
      .map((ch, i) => (flags[i] ? ch.toUpperCase() : ch.toLowerCase()))
      .join('')
  )

describe('isSafeMediaSrc fuzz', () => {
  it('blocks SVG data URIs with any case or embedded C0 control bytes', () => {
    fc.assert(
      fc.property(
        randomCaseArb('data:image/svg+xml'),
        fc.array(controlCharArb, { minLength: 0, maxLength: 18 }),
        fc.constantFrom(';base64,PHN2Zz4=', ',<svg onload=alert(1)>'),
        (prefix, controls, body) => {
          const uri = `${injectControls(prefix, controls)}${body}`
          expect(isSafeMediaSrc(uri, { allowInlineImage: true })).toBe(false)
          expect(isSafeMediaSrc(uri, { allowInlineImage: false })).toBe(false)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })

  it('allows only allowlisted raster data URIs when allowInlineImage is true', () => {
    const rasterArb = fc.constantFrom(
      'png',
      'jpeg',
      'jpg',
      'gif',
      'webp',
      'avif',
      'bmp',
      'x-icon',
      'vnd.microsoft.icon'
    )

    fc.assert(
      fc.property(rasterArb, fc.string({ maxLength: 40 }), (fmt, body) => {
        const uri = `data:image/${fmt};base64,${body}`
        expect(isSafeMediaSrc(uri, { allowInlineImage: true })).toBe(true)
        expect(isSafeMediaSrc(uri, { allowInlineImage: false })).toBe(false)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it('never admits banned schemes or SVG data URIs on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), fc.boolean(), (raw, allowInlineImage) => {
        const ok = isSafeMediaSrc(raw, { allowInlineImage })
        if (!ok) return
        let parsed: URL
        try {
          parsed = new URL(raw)
        } catch {
          return
        }
        expect(BANNED_NON_DATA.has(parsed.protocol)).toBe(false)
        if (parsed.protocol === 'data:') {
          expect(allowInlineImage).toBe(true)
          expect(parsed.pathname.toLowerCase().startsWith('image/svg')).toBe(false)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
