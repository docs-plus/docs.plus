import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { createURLDecisions } from '../../url-decisions'
import { isSafeHref, toStoredLink } from '../validateURL'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)
const BANNED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:'])

const controlCharArb = fc.integer({ min: 0, max: 0x20 }).map((n) => String.fromCharCode(n))

const obfuscateWithControls = (word: string, controls: string[]): string => {
  let out = ''
  for (let i = 0; i < word.length; i += 1) {
    if (i < controls.length) out += controls[i]
    out += word[i]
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

describe('extension-hyperlink url gate fuzz', () => {
  const decisions = createURLDecisions()

  it('blocks banned schemes obfuscated with arbitrary case and C0 control bytes', () => {
    const schemeArb = fc
      .constantFrom('javascript', 'data', 'vbscript', 'file', 'blob')
      .chain(randomCaseArb)

    fc.assert(
      fc.property(
        schemeArb,
        fc.array(controlCharArb, { minLength: 1, maxLength: 12 }),
        fc.string({ maxLength: 60 }),
        (scheme, controls, payload) => {
          const href = `${obfuscateWithControls(`${scheme}:`, controls)}${payload}`
          expect(isSafeHref(href)).toBe(false)
          expect(toStoredLink(href)).toBeNull()
          expect(decisions.forWrite({ kind: 'href', href })).toEqual([])
          expect(decisions.forRead(href).navigable).toBe(false)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })

  it('never throws and never emits a WHATWG-parsed banned scheme on arbitrary inputs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (raw) => {
        const stored = toStoredLink(raw)
        if (stored !== null) {
          expect(isSafeHref(stored)).toBe(true)
          try {
            expect(BANNED_SCHEMES.has(new URL(stored).protocol)).toBe(false)
          } catch {
            // Relative or bare-domain hrefs carry no scheme.
          }
        }

        const results = decisions.forWrite({ kind: 'href', href: raw })
        for (const item of results) {
          expect(isSafeHref(item.href)).toBe(true)
          try {
            expect(BANNED_SCHEMES.has(new URL(item.href).protocol)).toBe(false)
          } catch {
            // Relative hrefs carry no scheme.
          }
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
