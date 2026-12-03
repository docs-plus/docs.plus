import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { padUrlCore } from './padUrlCore'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)
const ORIGIN = 'https://docs.plus'

describe('padUrlCore fuzz', () => {
  it('format never swaps the origin for any document slug', () => {
    const hostileSlugArb = fc.oneof(
      fc.string({ maxLength: 100 }),
      fc
        .tuple(
          fc.constantFrom('/', '//', '\\', '/\\', '\t/', '\n//', ' '),
          fc.string({ maxLength: 60 })
        )
        .map(([prefix, rest]) => `${prefix}${rest}`)
    )

    fc.assert(
      fc.property(hostileSlugArb, (slug) => {
        const out = padUrlCore.format({ kind: 'document', slug }, { origin: ORIGIN, slug: '' })
        const parsed = new URL(out)
        expect(parsed.origin).toBe(ORIGIN)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it('plan never throws on arbitrary live URLs or filterOpen hrefs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), fc.string({ maxLength: 120 }), (live, href) => {
        const result = padUrlCore.plan(
          { kind: 'filterOpen', href },
          { origin: ORIGIN, live, trailOf: () => null }
        )
        if (result !== null) {
          expect(result.to.startsWith('/')).toBe(true)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it('parse never throws and sameOrigin matches parsed URL origin', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 150 }), (href) => {
        const parsed = padUrlCore.parse(href, ORIGIN)
        if (parsed === null) return
        const expectedSameOrigin = new URL(href, ORIGIN).origin === ORIGIN
        expect(parsed.sameOrigin).toBe(expectedSameOrigin)
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
