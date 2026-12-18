import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { type TokenVerifyOutcome, verifySupabaseTokenOutcome } from '../../../lib/auth'
import { metricsText, rateLimitFailOpenTotal, register } from '../../../lib/metrics/registry'
import { seedRestAlertSeries } from '../../../lib/metrics/rest'
import type { RedisClient } from '../../../types/redis.types'
import {
  type AdminAuthDeps,
  type AdminUsersClient,
  createAdminAuthMiddleware,
  createFailClosedAdminLimiter
} from '../adminAuth'

const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const FIXED_NOW_SEC = 1_750_000_000
const FUTURE_EXP = FIXED_NOW_SEC + 3600
const CLIENT_IP = '203.0.113.42'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

const VALID_ADMIN_TOKEN = makeJwt({ sub: ADMIN_ID, exp: FUTURE_EXP })
const VALID_NON_ADMIN_TOKEN = makeJwt({ sub: OTHER_ID, exp: FUTURE_EXP })
const CONNECTED_APP_TOKEN = makeJwt({ sub: ADMIN_ID, exp: FUTURE_EXP, client_id: 'oauth-client-1' })

function makeMemoryRateLimitRedis(opts?: { failOnRead?: boolean; failOnWrite?: boolean }) {
  const counts = new Map<string, number>()
  const ttls = new Map<string, number>()

  const client = {
    defineCommand: () => {},
    rlflxIncr: async (args: [string, string, string, string, string]) => {
      if (opts?.failOnWrite) throw new Error('redis write error')
      const [key, pointsToConsume, secDuration] = args
      const next = (counts.get(key) ?? 0) + Number(pointsToConsume)
      const ttlMs = ttls.get(key) ?? Number(secDuration) * 1000
      counts.set(key, next)
      ttls.set(key, ttlMs)
      return [next, ttlMs]
    },
    multi: () => {
      let readKey = ''
      const chain = {
        get: (key: string) => {
          readKey = key
          return chain
        },
        pttl: () => chain,
        exec: async () => {
          if (opts?.failOnRead) throw new Error('redis read error')
          const value = counts.get(readKey)
          if (value === undefined) {
            return [
              [null, null],
              [null, -2]
            ]
          }
          return [
            [null, String(value)],
            [null, ttls.get(readKey) ?? 60_000]
          ]
        }
      }
      return chain
    }
  } as unknown as RedisClient

  return {
    client,
    counts,
    countFor: (prefix: string, id: string) => counts.get(`${prefix}:${id}`) ?? 0,
    setCount: (prefix: string, id: string, value: number, ttlMs = 60_000) => {
      counts.set(`${prefix}:${id}`, value)
      ttls.set(`${prefix}:${id}`, ttlMs)
    }
  }
}

function makeSupabaseStub(
  handler: (userId: string) => Promise<{ data: { user_id: string } | null; error: unknown }>
): AdminUsersClient {
  return {
    from: () => ({
      select: () => ({
        eq: (_column: string, value: string) => ({
          maybeSingle: () => handler(value)
        })
      })
    })
  }
}

function createHarness(overrides?: Partial<AdminAuthDeps>) {
  const redis = makeMemoryRateLimitRedis()
  let verifyCalls = 0
  let adminLookupCalls = 0
  let lastVerifyOpts: Parameters<AdminAuthDeps['verifyToken']>[1]

  const middleware = createAdminAuthMiddleware({
    isProduction: false,
    adminOriginAllowlist: ['https://admin.docs.plus'],
    nowSec: () => FIXED_NOW_SEC,
    verifyDeadlineMs: 5_000,
    getRedisClient: () => redis.client,
    verifyToken: async (_token, opts) => {
      verifyCalls += 1
      lastVerifyOpts = opts
      return {
        kind: 'user',
        user: { sub: ADMIN_ID, email: 'admin@docs.plus' }
      }
    },
    getSupabaseClient: () =>
      makeSupabaseStub(async (userId) => {
        adminLookupCalls += 1
        return {
          data: userId === ADMIN_ID ? { user_id: ADMIN_ID } : null,
          error: null
        }
      }),
    ...overrides
  })

  const app = new Hono()
  app.use('/api/admin/*', middleware)
  app.all('/api/admin/test', (c) =>
    c.json({ ok: true, userId: c.get('userId'), method: c.req.method }, 200)
  )

  return {
    app,
    redis,
    getVerifyCalls: () => verifyCalls,
    getAdminLookupCalls: () => adminLookupCalls,
    getLastVerifyOpts: () => lastVerifyOpts
  }
}

async function readFailOpenMetric(bucket: string, reason: string): Promise<number> {
  const metric = await rateLimitFailOpenTotal.get()
  const entry = metric.values.find((v) => v.labels.bucket === bucket && v.labels.reason === reason)
  return entry?.value ?? 0
}

async function readTokenCacheCounter(result: 'hit' | 'miss'): Promise<number> {
  const metric = (await register.getMetricsAsJSON()).find(
    (m) => m.name === 'auth_token_cache_lookups_total'
  )
  const values = (metric?.values ?? []) as Array<{ value: number; labels: Record<string, string> }>
  return values.find((v) => v.labels.result === result)?.value ?? 0
}

describe('adminAuthMiddleware (#888)', () => {
  test('1. rejects missing/malformed, non-UUID sub, missing/non-numeric exp, and expired JWTs with 401, 0 upstream calls, and charges authFailLimiter', async () => {
    const harness = createHarness()

    const badRequests: Array<{ label: string; headers: Record<string, string> }> = [
      { label: 'missing auth header', headers: { 'x-real-ip': CLIENT_IP } },
      {
        label: 'malformed token',
        headers: { 'x-real-ip': CLIENT_IP, Authorization: 'Bearer not-a-jwt' }
      },
      {
        label: 'non-UUID sub',
        headers: {
          'x-real-ip': CLIENT_IP,
          Authorization: `Bearer ${makeJwt({ sub: 'admin-1', exp: FUTURE_EXP })}`
        }
      },
      {
        label: 'missing exp',
        headers: {
          'x-real-ip': CLIENT_IP,
          Authorization: `Bearer ${makeJwt({ sub: ADMIN_ID })}`
        }
      },
      {
        label: 'non-numeric exp',
        headers: {
          'x-real-ip': CLIENT_IP,
          Authorization: `Bearer ${makeJwt({ sub: ADMIN_ID, exp: String(FUTURE_EXP) })}`
        }
      },
      {
        label: 'expired exp',
        headers: {
          'x-real-ip': CLIENT_IP,
          Authorization: `Bearer ${makeJwt({ sub: ADMIN_ID, exp: FIXED_NOW_SEC })}`
        }
      }
    ]

    for (const req of badRequests) {
      const res = await harness.app.request('http://localhost/api/admin/test', {
        headers: req.headers
      })
      expect(res.status, req.label).toBe(401)
    }

    expect(harness.getVerifyCalls()).toBe(0)
    expect(harness.getAdminLookupCalls()).toBe(0)
    expect(harness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(badRequests.length)
  })

  test('2. rejects connected-app JWT before upstream calls with 403 CONNECTED_APP_FORBIDDEN and charges authFailLimiter', async () => {
    const harness = createHarness()

    const res = await harness.app.request('http://localhost/api/admin/test', {
      headers: {
        'x-real-ip': CLIENT_IP,
        Authorization: `Bearer ${CONNECTED_APP_TOKEN}`
      }
    })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: 'Connected apps cannot use admin routes',
      code: 'CONNECTED_APP_FORBIDDEN'
    })
    expect(harness.getVerifyCalls()).toBe(0)
    expect(harness.getAdminLookupCalls()).toBe(0)
    expect(harness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(1)
  })

  test('3. rejects disallowed production Origin with 403 ORIGIN_NOT_ALLOWED and allows configured Origin', async () => {
    const harness = createHarness({
      isProduction: true,
      adminOriginAllowlist: ['https://admin.docs.plus']
    })

    const blocked = await harness.app.request('http://localhost/api/admin/test', {
      headers: {
        Origin: 'https://docs.plus',
        Authorization: `Bearer ${VALID_ADMIN_TOKEN}`
      }
    })
    expect(blocked.status).toBe(403)
    expect(await blocked.json()).toEqual({
      error: 'Origin not allowed for admin routes',
      code: 'ORIGIN_NOT_ALLOWED'
    })
    expect(harness.getVerifyCalls()).toBe(0)

    const allowed = await harness.app.request('http://localhost/api/admin/test', {
      headers: {
        Origin: 'https://admin.docs.plus',
        Authorization: `Bearer ${VALID_ADMIN_TOKEN}`
      }
    })
    expect(allowed.status).toBe(200)
  })

  test('4. blocks exhausted per-IP rl-admin-auth-fail with 429 + Retry-After and 0 upstream calls; valid requests spend 0 fail points', async () => {
    const harness = createHarness()

    // Valid requests never spend auth-fail points.
    const ok = await harness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(ok.status).toBe(200)
    expect(harness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(0)

    // Exhaust the 60-point per-IP bucket, then send another request.
    harness.redis.setCount('rl-admin-auth-fail', CLIENT_IP, 60, 45_000)
    const callsBefore = harness.getVerifyCalls()

    const throttled = await harness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(throttled.status).toBe(429)
    expect(Number(throttled.headers.get('retry-after'))).toBe(45)
    expect(await throttled.json()).toEqual({
      error: 'Too many failed authentication attempts; try again later'
    })
    expect(harness.getVerifyCalls()).toBe(callsBefore)
  })

  test('4b. records admin-auth-fail fail-open metric on Redis read/write errors and seeds series at startup', async () => {
    seedRestAlertSeries()
    const metrics = await metricsText()
    expect(metrics).toContain(
      'rate_limit_fail_open_total{reason="timeout",bucket="admin-auth-fail"}'
    )
    expect(metrics).toContain(
      'rate_limit_fail_open_total{reason="store-error",bucket="admin-auth-fail"}'
    )
    expect(metrics).toContain('rate_limit_fail_open_total{reason="timeout",bucket="rl-admin-read"}')
    expect(metrics).toContain(
      'rate_limit_fail_open_total{reason="store-error",bucket="rl-admin-read"}'
    )

    const failingRedis = makeMemoryRateLimitRedis({ failOnRead: true, failOnWrite: true })
    const harness = createHarness({ getRedisClient: () => failingRedis.client })
    const before = await readFailOpenMetric('admin-auth-fail', 'store-error')

    const res = await harness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP }
    })
    expect(res.status).toBe(401)
    // Both pre-auth read and post-failure recordAuthFail failed open.
    expect(await readFailOpenMetric('admin-auth-fail', 'store-error')).toBe(before + 2)
  })

  test('4c. counts rl-admin-read fail-open metric when Redis fails on an authenticated GET', async () => {
    const failingRedis = makeMemoryRateLimitRedis({ failOnWrite: true })
    const harness = createHarness({ getRedisClient: () => failingRedis.client })
    const before = await readFailOpenMetric('rl-admin-read', 'store-error')

    const res = await harness.app.request('http://localhost/api/admin/test', {
      method: 'GET',
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(res.status).toBe(200)
    expect(await readFailOpenMetric('rl-admin-read', 'store-error')).toBe(before + 1)
  })

  test('5. runs GoTrue (deadlineMs: 5000) and admin_users in parallel, evaluates outcome first, checks sub match, returns ADMIN_ACCESS_REQUIRED, and never charges authFailLimiter on 503/500', async () => {
    // 5a. Prove true parallelism via a two-party barrier (deadlocks if serial).
    let bothStartedResolve!: () => void
    let startedCount = 0
    const bothStarted = new Promise<void>((resolve) => {
      bothStartedResolve = resolve
    })
    const markStarted = async () => {
      startedCount += 1
      if (startedCount === 2) bothStartedResolve()
      await bothStarted
    }

    const parallelHarness = createHarness({
      verifyToken: async (_token, opts) => {
        expect(opts).toEqual({ bypassCache: true, deadlineMs: 5_000 })
        await markStarted()
        return { kind: 'user', user: { sub: ADMIN_ID, email: 'admin@docs.plus' } }
      },
      getSupabaseClient: () =>
        makeSupabaseStub(async () => {
          await markStarted()
          return { data: { user_id: ADMIN_ID }, error: null }
        })
    })
    const parallelRes = await parallelHarness.app.request('http://localhost/api/admin/test', {
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(parallelRes.status).toBe(200)

    // 5b. Outcome is evaluated strictly before admin_users (even when admin_users throws).
    const invalidOverDbError = createHarness({
      verifyToken: async () => ({ kind: 'invalid' }),
      getSupabaseClient: () =>
        makeSupabaseStub(async () => {
          throw new Error('postgrest exploded')
        })
    })
    const invalidRes = await invalidOverDbError.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(invalidRes.status).toBe(401)
    expect(invalidOverDbError.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(1)

    // 5c. Subject mismatch returns 401 and charges authFailLimiter.
    const mismatchHarness = createHarness({
      verifyToken: async () => ({ kind: 'user', user: { sub: OTHER_ID } })
    })
    const mismatchRes = await mismatchHarness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(mismatchRes.status).toBe(401)
    expect(mismatchHarness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(1)

    // 5d. Non-admin returns 403 ADMIN_ACCESS_REQUIRED and charges authFailLimiter.
    const nonAdminHarness = createHarness({
      verifyToken: async () => ({ kind: 'user', user: { sub: OTHER_ID } })
    })
    const nonAdminRes = await nonAdminHarness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_NON_ADMIN_TOKEN}` }
    })
    expect(nonAdminRes.status).toBe(403)
    expect(await nonAdminRes.json()).toEqual({
      error: 'Admin access required',
      code: 'ADMIN_ACCESS_REQUIRED'
    })
    expect(nonAdminHarness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(1)

    // 5e. 503 (GoTrue unavailable) and 500 (admin_users error / timeout) never charge authFailLimiter.
    const unavailableHarness = createHarness({
      verifyToken: async () => ({ kind: 'unavailable' })
    })
    const res503 = await unavailableHarness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(res503.status).toBe(503)
    expect(unavailableHarness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(0)

    const dbErrorHarness = createHarness({
      getSupabaseClient: () =>
        makeSupabaseStub(async () => ({ data: null, error: { message: 'db down' } }))
    })
    const res500 = await dbErrorHarness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(res500.status).toBe(500)
    expect(dbErrorHarness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(0)

    const dbTimeoutHarness = createHarness({
      verifyDeadlineMs: 25,
      getSupabaseClient: () =>
        makeSupabaseStub(
          () =>
            new Promise(() => {
              // intentionally unresolved to exercise withinTimeout
            })
        )
    })
    const resTimeout = await dbTimeoutHarness.app.request('http://localhost/api/admin/test', {
      headers: { 'x-real-ip': CLIENT_IP, Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(resTimeout.status).toBe(500)
    expect(dbTimeoutHarness.redis.countFor('rl-admin-auth-fail', CLIENT_IP)).toBe(0)
  })

  test('6. coalesces concurrent GET requests into 1 verify + 1 admin_users lookup, spends N read tokens outside flight, and runs fresh verify on subsequent GET (0 ms TTL)', async () => {
    let verifyCount = 0
    let adminCount = 0
    let releaseVerify!: () => void
    let gate = new Promise<void>((resolve) => {
      releaseVerify = resolve
    })

    const harness = createHarness({
      verifyToken: async () => {
        verifyCount += 1
        await gate
        return { kind: 'user', user: { sub: ADMIN_ID } } as TokenVerifyOutcome
      },
      getSupabaseClient: () =>
        makeSupabaseStub(async () => {
          adminCount += 1
          await gate
          return { data: { user_id: ADMIN_ID }, error: null }
        })
    })

    const methods = ['GET', 'GET', 'GET', 'HEAD'] as const
    const pending = methods.map((method) =>
      harness.app.request('http://localhost/api/admin/test', {
        method,
        headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
      })
    )

    // Allow microtasks to enter single-flight before releasing.
    await Bun.sleep(10)
    releaseVerify()

    const responses = await Promise.all(pending)
    expect(responses.every((r) => r.status === 200)).toBe(true)
    expect(verifyCount).toBe(1)
    expect(adminCount).toBe(1)
    // Every request in the burst spent its own rl-admin-read point outside the flight.
    expect(harness.redis.countFor('rl-admin-read', ADMIN_ID)).toBe(methods.length)

    // Subsequent sequential GET runs a fresh verification (0 ms post-settlement TTL).
    gate = Promise.resolve()
    const nextRes = await harness.app.request('http://localhost/api/admin/test', {
      method: 'GET',
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(nextRes.status).toBe(200)
    expect(verifyCount).toBe(2)
    expect(adminCount).toBe(2)
    expect(harness.redis.countFor('rl-admin-read', ADMIN_ID)).toBe(methods.length + 1)
  })

  test('7. bypasses single-flight for concurrent POST/PUT/PATCH/DELETE mutations', async () => {
    let verifyCount = 0
    let adminCount = 0

    const harness = createHarness({
      verifyToken: async () => {
        verifyCount += 1
        await Bun.sleep(15)
        return { kind: 'user', user: { sub: ADMIN_ID } }
      },
      getSupabaseClient: () =>
        makeSupabaseStub(async () => {
          adminCount += 1
          await Bun.sleep(15)
          return { data: { user_id: ADMIN_ID }, error: null }
        })
    })

    const methods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const
    const responses = await Promise.all(
      methods.map((method) =>
        harness.app.request('http://localhost/api/admin/test', {
          method,
          headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
        })
      )
    )

    expect(responses.every((r) => r.status === 200)).toBe(true)
    expect(verifyCount).toBe(methods.length)
    expect(adminCount).toBe(methods.length)
    expect(harness.redis.countFor('rl-admin-write', ADMIN_ID)).toBe(methods.length)
  })

  test('8. fails closed with 503 on prod mutations when Redis is missing and recovers in both adminAuthMiddleware and createFailClosedAdminLimiter once Redis becomes non-null', async () => {
    const memoryRedis = makeMemoryRateLimitRedis()
    let currentRedis: RedisClient | null = null

    const harness = createHarness({
      isProduction: true,
      getRedisClient: () => currentRedis
    })

    // Cold Redis on prod mutation -> 503 fail-closed (never silently fail-open).
    const firstPost = await harness.app.request('http://localhost/api/admin/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(firstPost.status).toBe(503)
    expect(await firstPost.json()).toEqual({ error: 'Rate limiter unavailable; retry shortly' })

    // Redis becomes available -> getAdminLimiters() recovers on next request.
    currentRedis = memoryRedis.client
    const recoveredPost = await harness.app.request('http://localhost/api/admin/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_ADMIN_TOKEN}` }
    })
    expect(recoveredPost.status).toBe(200)
    expect(memoryRedis.countFor('rl-admin-write', ADMIN_ID)).toBe(1)

    // Same cold-Redis recovery invariant for createFailClosedAdminLimiter().
    let resendRedis: RedisClient | null = null
    const resendApp = new Hono()
    resendApp.use('*', async (c, next) => {
      c.set('userId', ADMIN_ID)
      await next()
    })
    resendApp.post(
      '/resend',
      createFailClosedAdminLimiter({
        points: 5,
        duration: 900,
        keyPrefix: 'rl-admin-resend',
        getRedisClient: () => resendRedis
      }),
      (c) => c.json({ ok: true }, 200)
    )

    const coldResend = await resendApp.request('http://localhost/resend', { method: 'POST' })
    expect(coldResend.status).toBe(503)

    resendRedis = memoryRedis.client
    const warmResend = await resendApp.request('http://localhost/resend', { method: 'POST' })
    expect(warmResend.status).toBe(200)
    expect(memoryRedis.countFor('rl-admin-resend', ADMIN_ID)).toBe(1)
  })

  test('9. verifySupabaseTokenOutcome with bypassCache: true does not increment auth_token_cache_lookups_total{result="miss"}', async () => {
    const missBefore = await readTokenCacheCounter('miss')
    const hitBefore = await readTokenCacheCounter('hit')

    const outcome = await verifySupabaseTokenOutcome('tok-admin-bypass-metric-check', {
      bypassCache: true,
      getUser: async () => ({
        data: { user: { id: ADMIN_ID, email: 'admin@docs.plus' } },
        error: null
      })
    })

    expect(outcome.kind).toBe('user')
    expect(await readTokenCacheCounter('miss')).toBe(missBefore)
    expect(await readTokenCacheCounter('hit')).toBe(hitBefore)
  })
})
