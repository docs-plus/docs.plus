import { describe, expect, test } from 'bun:test'

import { register } from '../metrics/registry'
import {
  isTransientAuthFailure,
  MAX_TOKEN_CACHE,
  verifySupabaseTokenOutcome,
  type VerifyTokenOptions
} from '../auth'

type GetUserResult = Awaited<ReturnType<NonNullable<VerifyTokenOptions['getUser']>>>

function stubGetUser(resolve: () => GetUserResult): NonNullable<VerifyTokenOptions['getUser']> {
  return async () => resolve()
}

describe('isTransientAuthFailure', () => {
  test('treats 429, 5xx, and missing status as transient', () => {
    expect(isTransientAuthFailure({ status: 429 })).toBe(true)
    expect(isTransientAuthFailure({ status: 503 })).toBe(true)
    expect(isTransientAuthFailure({ message: 'network' } as { status?: number })).toBe(true)
  })

  test('treats definitive 4xx as non-transient', () => {
    expect(isTransientAuthFailure({ status: 401 })).toBe(false)
    expect(isTransientAuthFailure({ status: 403 })).toBe(false)
    expect(isTransientAuthFailure(null)).toBe(false)
  })
})

describe('verifySupabaseTokenOutcome', () => {
  test('returns user on success', async () => {
    const outcome = await verifySupabaseTokenOutcome('tok-success', {
      getUser: stubGetUser(() => ({
        data: { user: { id: 'u1', email: 'a@b.c' } },
        error: null
      }))
    })
    expect(outcome).toEqual({
      kind: 'user',
      user: { sub: 'u1', email: 'a@b.c', is_anonymous: undefined, user_metadata: undefined }
    })
  })

  test('returns invalid for a definitive 4xx', async () => {
    const outcome = await verifySupabaseTokenOutcome('tok-definitive-401', {
      getUser: stubGetUser(() => ({
        data: { user: null },
        error: { status: 401, message: 'bad jwt' }
      }))
    })
    expect(outcome).toEqual({ kind: 'invalid' })
  })

  test('returns unavailable on 5xx / network / 429', async () => {
    for (const [token, error] of [
      ['tok-transient-5xx', { status: 503, message: 'upstream down' }],
      ['tok-transient-nostatus', { message: 'network' }],
      ['tok-transient-429', { status: 429, message: 'slow down' }]
    ] as const) {
      const outcome = await verifySupabaseTokenOutcome(token, {
        getUser: stubGetUser(() => ({ data: { user: null }, error }))
      })
      expect(outcome.kind).toBe('unavailable')
    }
  })

  test('negative-caches a definitive invalid token across a later valid backend', async () => {
    let phase: 'invalid' | 'valid' = 'invalid'
    const getUser = stubGetUser(() =>
      phase === 'invalid'
        ? { data: { user: null }, error: { status: 401, message: 'bad jwt' } }
        : { data: { user: { id: 'u-late', email: 'l@x.c' } }, error: null }
    )

    expect(await verifySupabaseTokenOutcome('tok-neg-cache', { getUser })).toEqual({
      kind: 'invalid'
    })
    phase = 'valid'
    // Same token string must stay invalid for the negative-cache window.
    expect(await verifySupabaseTokenOutcome('tok-neg-cache', { getUser })).toEqual({
      kind: 'invalid'
    })
  })

  test('does not cache an unavailable failure', async () => {
    let phase: 'down' | 'up' = 'down'
    const getUser = stubGetUser(() =>
      phase === 'down'
        ? { data: { user: null }, error: { status: 503, message: 'upstream down' } }
        : { data: { user: { id: 'u-flip', email: 'f@x.c' } }, error: null }
    )

    expect((await verifySupabaseTokenOutcome('tok-flip', { getUser })).kind).toBe('unavailable')
    phase = 'up'
    const outcome = await verifySupabaseTokenOutcome('tok-flip', { getUser })
    expect(outcome).toEqual({
      kind: 'user',
      user: {
        sub: 'u-flip',
        email: 'f@x.c',
        is_anonymous: undefined,
        user_metadata: undefined
      }
    })
  })

  test('maps a thrown getUser to unavailable', async () => {
    const outcome = await verifySupabaseTokenOutcome('tok-throw', {
      getUser: async () => {
        throw new Error('socket hang up')
      }
    })
    expect(outcome.kind).toBe('unavailable')
  })

  test('maps a getUser stalled past deadlineMs to unavailable and caches nothing', async () => {
    // The stall must end: a later verify of this token joins the call in flight.
    let release: (r: GetUserResult) => void = () => {}
    const stalled = await verifySupabaseTokenOutcome('tok-deadline-race', {
      getUser: () => new Promise((resolve) => (release = resolve)),
      deadlineMs: 50
    })
    expect(stalled.kind).toBe('unavailable')
    release({ data: { user: null }, error: { status: 503, message: 'upstream down' } })
    await Bun.sleep(0)

    // A cached negative entry would answer invalid here without calling getUser.
    const outcome = await verifySupabaseTokenOutcome('tok-deadline-race', {
      getUser: stubGetUser(() => ({ data: { user: { id: 'u-late' } }, error: null }))
    })
    expect(outcome.kind).toBe('user')
  })

  // Resolves after delayMs, so concurrent verifies overlap the one call in flight.
  function slowGetUser(delayMs: number, result: () => GetUserResult) {
    const counter = { calls: 0 }
    const getUser: NonNullable<VerifyTokenOptions['getUser']> = async () => {
      counter.calls += 1
      await Bun.sleep(delayMs)
      return result()
    }
    return { counter, getUser }
  }

  test('concurrent verifies of one token share one getUser call', async () => {
    const { counter, getUser } = slowGetUser(20, () => ({
      data: { user: { id: 'u-burst' } },
      error: null
    }))
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => verifySupabaseTokenOutcome('tok-burst', { getUser }))
    )
    expect(counter.calls).toBe(1)
    expect(outcomes.every((o) => o.kind === 'user')).toBe(true)
  })

  test('a shared unavailable result reaches every joined caller and is not cached', async () => {
    let down = true
    const { counter, getUser } = slowGetUser(20, () =>
      down
        ? { data: { user: null }, error: { status: 503, message: 'upstream down' } }
        : { data: { user: { id: 'u-burst-503' } }, error: null }
    )
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () => verifySupabaseTokenOutcome('tok-burst-503', { getUser }))
    )
    expect(counter.calls).toBe(1)
    expect(outcomes.every((o) => o.kind === 'unavailable')).toBe(true)

    down = false
    expect((await verifySupabaseTokenOutcome('tok-burst-503', { getUser })).kind).toBe('user')
    expect(counter.calls).toBe(2)
  })

  test("one caller's deadline never ends a joined caller early", async () => {
    const { counter, getUser } = slowGetUser(150, () => ({
      data: { user: { id: 'u-joined' } },
      error: null
    }))
    const a = verifySupabaseTokenOutcome('tok-joined', { getUser, deadlineMs: 50 })
    const b = verifySupabaseTokenOutcome('tok-joined', { getUser })
    // C starts after A's deadline fired, so it proves the timeout kept the key.
    await Bun.sleep(80)
    const c = verifySupabaseTokenOutcome('tok-joined', { getUser })

    expect((await a).kind).toBe('unavailable')
    expect((await b).kind).toBe('user')
    expect((await c).kind).toBe('user')
    expect(counter.calls).toBe(1)
  })

  // Reads one metric sample, so the assertions below compare deltas rather than
  // totals. Other tests in this file also verify tokens, so a total would drift.
  const sample = async (name: string, label?: string): Promise<number> => {
    const metric = (await register.getMetricsAsJSON()).find((m) => m.name === name)
    const values = (metric?.values ?? []) as { value: number; labels: Record<string, string> }[]
    if (!label) return values[0]?.value ?? 0
    return values.find((v) => v.labels.result === label)?.value ?? 0
  }

  test('the cache gauge and the lookup counters track real usage', async () => {
    const getUser = stubGetUser(() => ({
      data: { user: { id: 'u-metric', email: 'm@metric.c' } },
      error: null
    }))

    const missBefore = await sample('auth_token_cache_lookups_total', 'miss')
    const hitBefore = await sample('auth_token_cache_lookups_total', 'hit')
    const sizeBefore = await sample('auth_token_cache_size')

    await verifySupabaseTokenOutcome('tok-metric-1', { getUser })
    await verifySupabaseTokenOutcome('tok-metric-1', { getUser })

    expect(await sample('auth_token_cache_lookups_total', 'miss')).toBe(missBefore + 1)
    expect(await sample('auth_token_cache_lookups_total', 'hit')).toBe(hitBefore + 1)
    // The gauge reads tokenCache.size at scrape time, so one new token adds one.
    expect(await sample('auth_token_cache_size')).toBe(sizeBefore + 1)
  })

  // Last in the file on purpose: filling the cache evicts the tokens seeded above.
  // It asserts only on tokens it inserts itself. Anything already cached is older,
  // so it is evicted before the first flood token, whatever ran before.
  test('evicts the oldest token instead of clearing the whole cache', async () => {
    let calls = 0
    const getUser = stubGetUser(() => {
      calls += 1
      return { data: { user: { id: 'u-flood', email: 'f@flood.c' } }, error: null }
    })

    // Driven by the constant, so raising the cap cannot silently void this test.
    // One more token than the cap overflows it by exactly one.
    for (let i = 0; i <= MAX_TOKEN_CACHE; i += 1) {
      await verifySupabaseTokenOutcome(`tok-flood-${i}`, { getUser })
    }
    expect(calls).toBe(MAX_TOKEN_CACHE + 1)

    // The survivor is read first. Re-verifying the evicted token below re-caches it,
    // and that set evicts whatever is then oldest — which is this very token.
    await verifySupabaseTokenOutcome('tok-flood-1', { getUser })
    expect(calls).toBe(MAX_TOKEN_CACHE + 1)

    // Only the oldest was dropped, so it costs one fresh Supabase Auth round trip.
    // A clear() would have made every one of the survivors cost one instead.
    await verifySupabaseTokenOutcome('tok-flood-0', { getUser })
    expect(calls).toBe(MAX_TOKEN_CACHE + 2)
  })
})
