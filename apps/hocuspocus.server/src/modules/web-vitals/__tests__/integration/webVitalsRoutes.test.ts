import { describe, expect, it, spyOn } from 'bun:test'
import { Hono } from 'hono'

import { httpLogger } from '../../../../lib/logger'
import {
  seedRestAlertSeries,
  WEB_VITALS_DROP_REASONS,
  webVitalsCls,
  webVitalsDroppedTotal,
  webVitalsSeconds
} from '../../../../lib/metrics/rest'
import { setupMiddleware } from '../../../../middleware'
import type { RedisClient } from '../../../../types/redis.types'
import { init, WEB_VITALS_MOUNT_PATH, WEB_VITALS_RATE_LIMIT_POINTS } from '../../index'

const ALLOWED_ORIGIN = 'https://docs.plus'

const makeMemoryRateLimitRedis = (): RedisClient => {
  const counts = new Map<string, number>()
  return {
    defineCommand: () => {},
    rlflxIncr: async (args: [string, string, string, string, string]) => {
      const [key, pointsToConsume, secDuration] = args
      const next = (counts.get(key) ?? 0) + Number(pointsToConsume)
      counts.set(key, next)
      return [next, Number(secDuration) * 1000]
    }
  } as unknown as RedisClient
}

const makeFailingRateLimitRedis = (): RedisClient =>
  ({
    defineCommand: () => {},
    rlflxIncr: async () => {
      throw new Error('redis unavailable')
    }
  }) as unknown as RedisClient

const dropCount = async (reason: (typeof WEB_VITALS_DROP_REASONS)[number]): Promise<number> => {
  const { values } = await webVitalsDroppedTotal.get()
  const row = values.find((v) => v.labels.reason === reason)
  return row?.value ?? 0
}

const secondsStats = async (labels: {
  name: string
  route_group: string
  device: string
}): Promise<{ count: number; sum: number }> => {
  const { values } = await webVitalsSeconds.get()
  const countRow = values.find(
    (v) =>
      v.metricName === 'web_vitals_seconds_count' &&
      v.labels.name === labels.name &&
      v.labels.route_group === labels.route_group &&
      v.labels.device === labels.device
  )
  const sumRow = values.find(
    (v) =>
      v.metricName === 'web_vitals_seconds_sum' &&
      v.labels.name === labels.name &&
      v.labels.route_group === labels.route_group &&
      v.labels.device === labels.device
  )
  return { count: countRow?.value ?? 0, sum: sumRow?.value ?? 0 }
}

const clsStats = async (labels: {
  route_group: string
  device: string
}): Promise<{ count: number; sum: number }> => {
  const { values } = await webVitalsCls.get()
  const countRow = values.find(
    (v) =>
      v.metricName === 'web_vitals_cls_count' &&
      v.labels.route_group === labels.route_group &&
      v.labels.device === labels.device
  )
  const sumRow = values.find(
    (v) =>
      v.metricName === 'web_vitals_cls_sum' &&
      v.labels.route_group === labels.route_group &&
      v.labels.device === labels.device
  )
  return { count: countRow?.value ?? 0, sum: sumRow?.value ?? 0 }
}

const makeApp = (redis: RedisClient | null = null, allowedOrigins = [ALLOWED_ORIGIN]) => {
  const app = new Hono()
  app.route(WEB_VITALS_MOUNT_PATH, init({ allowedOrigins, redis }).router)
  return app
}

const postBeacon = async (
  app: Hono,
  body: string,
  headers: Record<string, string> = {}
): Promise<Response> =>
  app.request(`http://localhost${WEB_VITALS_MOUNT_PATH}`, {
    method: 'POST',
    headers: {
      Origin: ALLOWED_ORIGIN,
      'Content-Type': 'text/plain;charset=UTF-8',
      'X-Real-IP': '203.0.113.50',
      ...headers
    },
    body
  })

describe('POST /api/web-vitals', () => {
  it('seeds all drop reasons in seedRestAlertSeries', async () => {
    seedRestAlertSeries()
    const { values } = await webVitalsDroppedTotal.get()
    const reasons = new Set(values.map((v) => v.labels.reason))
    for (const reason of WEB_VITALS_DROP_REASONS) {
      expect(reasons.has(reason)).toBe(true)
    }
  })

  it('observes LCP, INP, FCP, and TTFB in seconds from ms payloads', async () => {
    const app = makeApp()
    const samples = [
      { name: 'LCP', value: 2450, route_group: 'pad', device: 'desktop' },
      { name: 'INP', value: 180, route_group: 'home', device: 'mobile' },
      { name: 'FCP', value: 1200, route_group: 'other', device: 'desktop' },
      { name: 'TTFB', value: 350, route_group: 'pad', device: 'mobile' }
    ] as const

    for (const sample of samples) {
      const before = await secondsStats({
        name: sample.name,
        route_group: sample.route_group,
        device: sample.device
      })
      const res = await postBeacon(app, JSON.stringify(sample))
      expect(res.status).toBe(204)
      expect(await res.text()).toBe('')

      const after = await secondsStats({
        name: sample.name,
        route_group: sample.route_group,
        device: sample.device
      })
      expect(after.count - before.count).toBe(1)
      expect(after.sum - before.sum).toBeCloseTo(sample.value / 1_000, 6)
    }
  })

  it('observes CLS in the unitless histogram', async () => {
    const app = makeApp()
    const before = await clsStats({ route_group: 'home', device: 'mobile' })

    const res = await postBeacon(
      app,
      JSON.stringify({ name: 'CLS', value: 0.08, route_group: 'home', device: 'mobile' })
    )
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')

    const after = await clsStats({ route_group: 'home', device: 'mobile' })
    expect(after.count - before.count).toBe(1)
    expect(after.sum - before.sum).toBeCloseTo(0.08, 6)
  })

  it('accepts inclusive range bounds and strips trailing slashes from allowedOrigins', async () => {
    const app = makeApp(null, ['https://docs.plus/'])
    const beforeLcp = await secondsStats({ name: 'LCP', route_group: 'pad', device: 'desktop' })
    const beforeInp = await secondsStats({ name: 'INP', route_group: 'pad', device: 'desktop' })
    const beforeCls = await clsStats({ route_group: 'pad', device: 'desktop' })

    expect(
      (
        await postBeacon(
          app,
          JSON.stringify({ name: 'LCP', value: 60_000, route_group: 'pad', device: 'desktop' })
        )
      ).status
    ).toBe(204)
    expect(
      (
        await postBeacon(
          app,
          JSON.stringify({ name: 'INP', value: 30_000, route_group: 'pad', device: 'desktop' })
        )
      ).status
    ).toBe(204)
    expect(
      (
        await postBeacon(
          app,
          JSON.stringify({ name: 'CLS', value: 5, route_group: 'pad', device: 'desktop' })
        )
      ).status
    ).toBe(204)

    expect((await secondsStats({ name: 'LCP', route_group: 'pad', device: 'desktop' })).count).toBe(
      beforeLcp.count + 1
    )
    expect((await secondsStats({ name: 'INP', route_group: 'pad', device: 'desktop' })).count).toBe(
      beforeInp.count + 1
    )
    expect((await clsStats({ route_group: 'pad', device: 'desktop' })).count).toBe(
      beforeCls.count + 1
    )
  })

  it('drops missing and disallowed origins with 204', async () => {
    const app = makeApp()
    const before = await dropCount('origin')
    const validBody = JSON.stringify({
      name: 'LCP',
      value: 1000,
      route_group: 'home',
      device: 'desktop'
    })

    const missingOrigin = await app.request(`http://localhost${WEB_VITALS_MOUNT_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Real-IP': '203.0.113.51' },
      body: validBody
    })
    expect(missingOrigin.status).toBe(204)
    expect(await missingOrigin.text()).toBe('')

    const foreignOrigin = await postBeacon(app, validBody, { Origin: 'https://evil.example' })
    expect(foreignOrigin.status).toBe(204)
    expect(await foreignOrigin.text()).toBe('')

    expect(await dropCount('origin')).toBe(before + 2)
  })

  it('drops invalid JSON and oversized bodies with parse reason', async () => {
    const app = makeApp()
    const before = await dropCount('parse')

    const badJson = await postBeacon(app, '{not-json')
    expect(badJson.status).toBe(204)

    const oversized = await postBeacon(app, JSON.stringify({ pad: 'x'.repeat(2100) }))
    expect(oversized.status).toBe(204)

    expect(await dropCount('parse')).toBe(before + 2)
  })

  it('drops disallowed labels and malformed shapes with invalid reason', async () => {
    const app = makeApp()
    const before = await dropCount('invalid')
    const payloads = [
      JSON.stringify({ name: 'FID', value: 10, route_group: 'home', device: 'desktop' }),
      JSON.stringify({ name: 'LCP', value: 1000, route_group: 'admin', device: 'desktop' }),
      JSON.stringify({ name: 'LCP', value: 1000, route_group: 'home', device: 'tablet' }),
      JSON.stringify({ name: 'LCP', value: '1000', route_group: 'home', device: 'desktop' }),
      JSON.stringify(['LCP', 1000])
    ]

    for (const payload of payloads) {
      const res = await postBeacon(app, payload)
      expect(res.status).toBe(204)
    }

    expect(await dropCount('invalid')).toBe(before + payloads.length)
  })

  it('drops out-of-range values with range reason', async () => {
    const app = makeApp()
    const before = await dropCount('range')
    const payloads = [
      { name: 'LCP', value: -1, route_group: 'home', device: 'desktop' },
      { name: 'LCP', value: 60_001, route_group: 'home', device: 'desktop' },
      { name: 'FCP', value: 60_001, route_group: 'home', device: 'desktop' },
      { name: 'TTFB', value: -0.5, route_group: 'home', device: 'desktop' },
      { name: 'INP', value: 30_001, route_group: 'home', device: 'desktop' },
      { name: 'CLS', value: -0.01, route_group: 'home', device: 'desktop' },
      { name: 'CLS', value: 5.01, route_group: 'home', device: 'desktop' }
    ]

    for (const payload of payloads) {
      const res = await postBeacon(app, JSON.stringify(payload))
      expect(res.status).toBe(204)
    }

    expect(await dropCount('range')).toBe(before + payloads.length)
  })

  it('drops the 31st request per IP within 60 s with 204 and rate reason', async () => {
    const redis = makeMemoryRateLimitRedis()
    const app = makeApp(redis)
    const beforeRate = await dropCount('rate')
    const beforeLcp = await secondsStats({ name: 'LCP', route_group: 'other', device: 'mobile' })
    const body = JSON.stringify({
      name: 'LCP',
      value: 1500,
      route_group: 'other',
      device: 'mobile'
    })

    for (let i = 0; i < WEB_VITALS_RATE_LIMIT_POINTS; i++) {
      const res = await postBeacon(app, body, { 'X-Real-IP': '198.51.100.1' })
      expect(res.status).toBe(204)
    }

    const overLimit = await postBeacon(app, body, { 'X-Real-IP': '198.51.100.1' })
    expect(overLimit.status).toBe(204)
    expect(await overLimit.text()).toBe('')
    expect(await dropCount('rate')).toBe(beforeRate + 1)

    // Another client IP still has full budget.
    const otherIp = await postBeacon(app, body, { 'X-Real-IP': '198.51.100.2' })
    expect(otherIp.status).toBe(204)
    expect(await dropCount('rate')).toBe(beforeRate + 1)

    const afterLcp = await secondsStats({ name: 'LCP', route_group: 'other', device: 'mobile' })
    expect(afterLcp.count - beforeLcp.count).toBe(WEB_VITALS_RATE_LIMIT_POINTS + 1)
  })

  it('passes through setupMiddleware with text/plain and leaves global IP budget untouched', async () => {
    const redis = makeMemoryRateLimitRedis()
    const app = new Hono()
    setupMiddleware(app, {
      mcpRateLimit: async () => ({ kind: 'fallthrough' }),
      storeClient: redis
    })
    app.route(WEB_VITALS_MOUNT_PATH, init({ allowedOrigins: [ALLOWED_ORIGIN], redis }).router)
    app.get('/api/ping', (c) => c.json({ ok: true }))

    const res = await postBeacon(
      app,
      JSON.stringify({ name: 'FCP', value: 900, route_group: 'home', device: 'desktop' }),
      { 'X-Real-IP': '198.51.100.99' }
    )
    expect(res.status).toBe(204)
    // Global limiter never set X-RateLimit headers on the beacon response.
    expect(res.headers.get('X-RateLimit-Limit')).toBeNull()

    const ping = await app.request('http://localhost/api/ping', {
      headers: { 'X-Real-IP': '198.51.100.99' }
    })
    expect(ping.status).toBe(200)
  })

  it('fails closed with 204, rate reason, and privacy-safe warn log when Redis errors', async () => {
    const app = makeApp(makeFailingRateLimitRedis())
    const beforeRate = await dropCount('rate')
    const beforeTtfb = await secondsStats({ name: 'TTFB', route_group: 'home', device: 'desktop' })
    const warnSpy = spyOn(httpLogger, 'warn').mockImplementation(() => {})

    try {
      const res = await postBeacon(
        app,
        JSON.stringify({ name: 'TTFB', value: 400, route_group: 'home', device: 'desktop' }),
        { 'X-Real-IP': '198.51.100.55', 'User-Agent': 'SecretAgent/1.0' }
      )

      expect(res.status).toBe(204)
      expect(await res.text()).toBe('')
      expect(await dropCount('rate')).toBe(beforeRate + 1)

      const afterTtfb = await secondsStats({ name: 'TTFB', route_group: 'home', device: 'desktop' })
      expect(afterTtfb.count).toBe(beforeTtfb.count)

      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ bucket: 'web-vitals', reason: 'store-error' }),
        expect.stringContaining('failing closed')
      )
      const serialized = JSON.stringify(warnSpy.mock.calls)
      expect(serialized).not.toContain('198.51.100.55')
      expect(serialized).not.toContain('SecretAgent')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('applies global rate limiter and request logger to non-POST requests on /api/web-vitals', async () => {
    const redis = makeMemoryRateLimitRedis()
    const app = new Hono()
    setupMiddleware(app, {
      mcpRateLimit: async () => ({ kind: 'fallthrough' }),
      storeClient: redis
    })
    app.route(WEB_VITALS_MOUNT_PATH, init({ allowedOrigins: [ALLOWED_ORIGIN], redis }).router)

    const infoSpy = spyOn(httpLogger, 'info').mockImplementation(() => {})
    const warnSpy = spyOn(httpLogger, 'warn').mockImplementation(() => {})
    try {
      const postRes = await postBeacon(
        app,
        JSON.stringify({ name: 'FCP', value: 700, route_group: 'home', device: 'desktop' }),
        { 'X-Real-IP': '198.51.100.101' }
      )
      expect(postRes.status).toBe(204)
      expect(postRes.headers.get('X-RateLimit-Limit')).toBeNull()
      expect(infoSpy).not.toHaveBeenCalled()

      const getRes = await app.request(`http://localhost${WEB_VITALS_MOUNT_PATH}`, {
        method: 'GET',
        headers: {
          'X-Real-IP': '198.51.100.101',
          'X-Forwarded-For': '203.0.113.250, 10.0.0.1'
        }
      })
      expect(getRes.status).toBe(404)
      expect(getRes.headers.get('X-RateLimit-Limit')).not.toBeNull()
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          msg: 'Incoming request',
          method: 'GET',
          path: WEB_VITALS_MOUNT_PATH,
          ip: '198.51.100.101'
        })
      )
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          msg: 'Request completed',
          method: 'GET',
          path: WEB_VITALS_MOUNT_PATH,
          status: 404,
          ip: '198.51.100.101'
        })
      )
    } finally {
      infoSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
