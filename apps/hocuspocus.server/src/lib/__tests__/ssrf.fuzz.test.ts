import { describe, expect, it } from 'bun:test'
import fc from 'fast-check'

import { createPublicAddressResolver, isSafeUrl, resolvesToPublicAddress } from '../ssrf'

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

describe('createPublicAddressResolver (Q7 worker-only 30 s positive DNS cache)', () => {
  it('enforces canonical normalization, sync blocklist, and IP-literal bypass with 0 DNS calls', async () => {
    let lookupCalls = 0
    const resolve = createPublicAddressResolver({
      ttlMs: 30_000,
      maxEntries: 2,
      lookup: async () => {
        lookupCalls++
        return [{ address: '93.184.216.34' }]
      }
    })

    // Disallowed hosts and IP literals never touch DNS or pollute the cache.
    expect(await resolve('https://localhost/push')).toBe(false)
    expect(await resolve('https://sub.localhost.../push')).toBe(false)
    expect(await resolve('https://svc.local./push')).toBe(false)
    expect(await resolve('https://db.internal/push')).toBe(false)
    expect(await resolve('https://redis/push')).toBe(false)
    expect(await resolve('https://127.0.0.1/push')).toBe(false)
    expect(await resolve('https://[::ffff:10.0.0.1]/push')).toBe(false)
    expect(await resolve('https://93.184.216.34/push')).toBe(true)
    expect(await resolve('not-a-url')).toBe(false)
    expect(lookupCalls).toBe(0)

    // Case and trailing dots share one canonical cache key.
    expect(await resolve('https://FCM.GoogleAPIs.com/fcm/send/1')).toBe(true)
    expect(await resolve('https://fcm.googleapis.com.../fcm/send/2')).toBe(true)
    expect(lookupCalls).toBe(1)
  })

  it('caches only all-public answers until TTL expiry and never caches private, mixed, empty, or errors', async () => {
    let clock = 1_000
    let lookupCalls = 0
    let nextResult: Array<{ address: string }> | Error = [{ address: '142.250.190.14' }]

    const resolve = createPublicAddressResolver({
      ttlMs: 30_000,
      maxEntries: 500,
      now: () => clock,
      lookup: async () => {
        lookupCalls++
        if (nextResult instanceof Error) throw nextResult
        return nextResult
      }
    })

    // 1. Positive hit cached for 30 s, then re-resolved (stops stale rebinding allow).
    expect(await resolve('https://fcm.googleapis.com/a')).toBe(true)
    expect(await resolve('https://fcm.googleapis.com/b')).toBe(true)
    expect(lookupCalls).toBe(1)

    clock += 30_000
    nextResult = [{ address: '127.0.0.1' }]
    expect(await resolve('https://fcm.googleapis.com/c')).toBe(false)
    expect(lookupCalls).toBe(2)

    // 2. Private, mixed (public + private), RFC 6890 IPv6, empty, and DNS errors are NEVER cached.
    const badAnswers: Array<Array<{ address: string }> | Error> = [
      [{ address: '10.0.0.1' }],
      [{ address: '142.250.190.14' }, { address: '100.64.0.5' }],
      [{ address: '::ffff:127.0.0.1' }],
      [{ address: '64:ff9b::192.168.1.1' }],
      [],
      new Error('EAI_AGAIN')
    ]
    for (const answer of badAnswers) {
      nextResult = answer
      const before = lookupCalls
      expect(await resolve('https://rebinder.example.com/push')).toBe(false)
      expect(lookupCalls).toBe(before + 1)
    }

    // Immediate next check still resolves fresh (no negative caching).
    nextResult = [{ address: '93.184.216.34' }]
    const beforeRecovery = lookupCalls
    expect(await resolve('https://rebinder.example.com/push')).toBe(true)
    expect(lookupCalls).toBe(beforeRecovery + 1)

    // 3. Uncached mode (`ttlMs: 0`) resolves on every call.
    let uncachedCalls = 0
    const uncached = createPublicAddressResolver({
      ttlMs: 0,
      lookup: async () => {
        uncachedCalls++
        return [{ address: '93.184.216.34' }]
      }
    })
    expect(await uncached('https://example.com/1')).toBe(true)
    expect(await uncached('https://example.com/2')).toBe(true)
    expect(uncachedCalls).toBe(2)
  })

  it('isolates per-caller AbortSignal on single-flight lookup so Caller A abort never fails Caller B', async () => {
    let lookupCalls = 0
    let releaseLookup!: (answers: Array<{ address: string }>) => void
    const resolve = createPublicAddressResolver({
      ttlMs: 30_000,
      lookup: () => {
        lookupCalls++
        return new Promise((r) => {
          releaseLookup = r
        })
      }
    })

    const controllerA = new AbortController()
    const callerA = resolve('https://web.push.apple.com/a', controllerA.signal)
    const callerB = resolve('https://web.push.apple.com/b')
    expect(lookupCalls).toBe(1)

    controllerA.abort(new DOMException('timed out', 'TimeoutError'))
    expect(await callerA).toBe(false)

    releaseLookup([{ address: '17.188.166.10' }])
    expect(await callerB).toBe(true)
    expect(lookupCalls).toBe(1)

    // Subsequent call hits the positive cache populated by Caller B.
    expect(await resolve('https://web.push.apple.com/c')).toBe(true)
    expect(lookupCalls).toBe(1)

    // Already-aborted signal returns false without issuing a lookup.
    const preAborted = new AbortController()
    preAborted.abort()
    expect(await resolve('https://fresh.example.com/x', preAborted.signal)).toBe(false)
    expect(lookupCalls).toBe(1)
  })

  it('evicts the least-recently-used entry at maxEntries and refreshes recency on cache hit', async () => {
    let lookupCalls = 0
    const resolve = createPublicAddressResolver({
      ttlMs: 30_000,
      maxEntries: 2,
      lookup: async () => {
        lookupCalls++
        return [{ address: '93.184.216.34' }]
      }
    })

    expect(await resolve('https://a.example.com/1')).toBe(true) // cache: [a]
    expect(await resolve('https://b.example.com/1')).toBe(true) // cache: [a, b]
    expect(lookupCalls).toBe(2)

    // Touch `a` so `b` becomes least-recently-used.
    expect(await resolve('https://a.example.com/2')).toBe(true) // cache: [b, a]
    expect(lookupCalls).toBe(2)

    // Inserting `c` evicts `b`, keeping `a` and `c`.
    expect(await resolve('https://c.example.com/1')).toBe(true) // cache: [a, c]
    expect(lookupCalls).toBe(3)

    expect(await resolve('https://a.example.com/3')).toBe(true) // hit
    expect(await resolve('https://c.example.com/2')).toBe(true) // hit
    expect(lookupCalls).toBe(3)

    expect(await resolve('https://b.example.com/2')).toBe(true) // miss (was evicted)
    expect(lookupCalls).toBe(4)
  })
})
