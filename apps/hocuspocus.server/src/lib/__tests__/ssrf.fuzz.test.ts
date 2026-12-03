import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { isSafeUrl, resolvesToPublicAddress } from '../ssrf'

const NUM_RUNS = Number(process.env.FUZZ_RUNS ?? 200)

const privateIpv4Arb = fc.oneof(
  fc.tuple(
    fc.constant(0),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(10),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(100),
    fc.integer({ min: 64, max: 127 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(127),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(169),
    fc.constant(254),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(172),
    fc.integer({ min: 16, max: 31 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(192),
    fc.constant(0),
    fc.constantFrom(0, 2),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(fc.constant(192), fc.constant(88), fc.constant(99), fc.integer({ min: 0, max: 255 })),
  fc.tuple(
    fc.constant(192),
    fc.constant(168),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(
    fc.constant(198),
    fc.constantFrom(18, 19),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  ),
  fc.tuple(fc.constant(198), fc.constant(51), fc.constant(100), fc.integer({ min: 0, max: 255 })),
  fc.tuple(fc.constant(203), fc.constant(0), fc.constant(113), fc.integer({ min: 0, max: 255 })),
  fc.tuple(
    fc.integer({ min: 224, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 })
  )
)

const hex16 = fc.integer({ min: 0, max: 0xffff }).map((n) => n.toString(16))

const nonGlobalIpv6Arb = fc.oneof(
  privateIpv4Arb.map(([a, b, c, d]) => `::${a}.${b}.${c}.${d}`),
  privateIpv4Arb.map(([a, b, c, d]) => `::ffff:${a}.${b}.${c}.${d}`),
  privateIpv4Arb.map(([a, b, c, d]) => `::ffff:0:${a}.${b}.${c}.${d}`),
  privateIpv4Arb.map(([a, b, c, d]) => `64:ff9b::${a}.${b}.${c}.${d}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `64:ff9b:1::${a}:${b}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `100::${a}:${b}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `2001::${a}:${b}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `2001:db8::${a}:${b}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `2001:2::${a}:${b}`),
  fc.tuple(hex16, hex16).map(([a, b]) => `2002:${a}:${b}::1`),
  fc
    .tuple(fc.integer({ min: 0xfc00, max: 0xfdff }), hex16)
    .map(([p, h]) => `${p.toString(16)}::${h}`),
  fc
    .tuple(fc.integer({ min: 0xfe80, max: 0xfebf }), hex16)
    .map(([p, h]) => `${p.toString(16)}::${h}`),
  fc
    .tuple(fc.integer({ min: 0xff00, max: 0xffff }), hex16)
    .map(([p, h]) => `${p.toString(16)}::${h}`)
)

describe('ssrf fuzz', () => {
  it('blocks every non-global IPv4 literal on both sync and async checks', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('http', 'https'),
        privateIpv4Arb,
        async (scheme, [a, b, c, d]) => {
          const url = `${scheme}://${a}.${b}.${c}.${d}/`
          expect(isSafeUrl(url)).toBe(false)
          expect(await resolvesToPublicAddress(url)).toBe(false)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })

  it('blocks every non-global IPv6 prefix on both sync and async checks', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('http', 'https'), nonGlobalIpv6Arb, async (scheme, ip6) => {
        const url = `${scheme}://[${ip6}]/`
        expect(isSafeUrl(url)).toBe(false)
        expect(await resolvesToPublicAddress(url)).toBe(false)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it('blocks localhost, .local, and .internal with any number of trailing dots', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('localhost', 'a.localhost', 'svc.local', 'db.internal'),
        fc.integer({ min: 1, max: 5 }),
        (host, dots) => {
          expect(isSafeUrl(`http://${host}${'.'.repeat(dots)}/`)).toBe(false)
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })

  it('never throws on arbitrary strings and admits only http(s) URLs with valid hosts', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        const ok = isSafeUrl(raw)
        if (!ok) return
        const parsed = new URL(raw)
        expect(parsed.protocol === 'http:' || parsed.protocol === 'https:').toBe(true)
        expect(parsed.hostname.length).toBeGreaterThan(0)
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
