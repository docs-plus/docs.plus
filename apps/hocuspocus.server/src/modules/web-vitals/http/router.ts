import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { RateLimiterRedis } from 'rate-limiter-flexible'

import { clientAddress } from '../../../lib/clientAddress'
import { consumeWithin } from '../../../lib/consumeWithin'
import {
  webVitalsCls,
  webVitalsDroppedTotal,
  type WebVitalsDropReason,
  webVitalsSeconds
} from '../../../lib/metrics'
import { MAX_BEACON_BODY_BYTES, parseBeacon } from '../domain/parseBeacon'
import type { InitDeps } from '../types'

export const WEB_VITALS_MOUNT_PATH = '/api/web-vitals'
export const WEB_VITALS_RATE_LIMIT_POINTS = 30
const WEB_VITALS_RATE_LIMIT_DURATION_S = 60
const WEB_VITALS_RATE_LIMIT_PREFIX = 'web-vitals'
const MAX_MEMORY_KEYS = 10_000

// Every drop returns 204 with an empty body. Callers see no retryable errors and cannot
// probe which check failed.
const dropBeacon = (c: Parameters<MiddlewareHandler>[0], reason: WebVitalsDropReason) => {
  webVitalsDroppedTotal.inc({ reason })
  return c.body(null, 204)
}

// Fixed-window map with no per-key timers. Prunes expired keys at cap and fails closed when full.
const createBoundedMemoryLimiter = (
  points: number,
  durationMs: number,
  maxKeys: number
): ((key: string) => boolean) => {
  const buckets = new Map<string, { count: number; resetAt: number }>()

  return (key: string): boolean => {
    const now = Date.now()
    const current = buckets.get(key)
    if (current && current.resetAt > now) {
      if (current.count >= points) return false
      current.count += 1
      return true
    }

    if (current) {
      buckets.delete(key)
    }

    if (buckets.size >= maxKeys) {
      for (const [entryKey, entry] of buckets) {
        if (entry.resetAt <= now) {
          buckets.delete(entryKey)
        }
      }
      if (buckets.size >= maxKeys) return false
    }

    buckets.set(key, { count: 1, resetAt: now + durationMs })
    return true
  }
}

const createBeaconAllowance = (redis: InitDeps['redis']): ((key: string) => Promise<boolean>) => {
  if (redis) {
    const limiter = new RateLimiterRedis({
      storeClient: redis,
      points: WEB_VITALS_RATE_LIMIT_POINTS,
      duration: WEB_VITALS_RATE_LIMIT_DURATION_S,
      keyPrefix: WEB_VITALS_RATE_LIMIT_PREFIX,
      execEvenly: false
    })
    return async (key: string) => (await consumeWithin(limiter, key)).kind === 'allowed'
  }

  const allowInMemory = createBoundedMemoryLimiter(
    WEB_VITALS_RATE_LIMIT_POINTS,
    WEB_VITALS_RATE_LIMIT_DURATION_S * 1_000,
    MAX_MEMORY_KEYS
  )
  return async (key: string) => allowInMemory(key)
}

export const createRouter = (deps: InitDeps): Hono => {
  const router = new Hono()
  const allowedOrigins = new Set(deps.allowedOrigins.map((origin) => origin.replace(/\/+$/, '')))
  const allowBeacon = createBeaconAllowance(deps.redis)

  const originGate: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('Origin')
    if (!origin || !allowedOrigins.has(origin)) {
      return dropBeacon(c, 'origin')
    }
    return next()
  }

  const rateLimitGate: MiddlewareHandler = async (c, next) => {
    const key = clientAddress(c) ?? 'direct'
    if (!(await allowBeacon(key))) {
      return dropBeacon(c, 'rate')
    }
    return next()
  }

  const beaconBodyLimit: MiddlewareHandler = bodyLimit({
    maxSize: MAX_BEACON_BODY_BYTES,
    onError: (c) => dropBeacon(c, 'parse')
  })

  router.post('/', originGate, rateLimitGate, beaconBodyLimit, async (c) => {
    let rawText: string
    try {
      rawText = await c.req.text()
    } catch {
      return dropBeacon(c, 'parse')
    }

    const result = parseBeacon(rawText)
    if (!result.ok) {
      return dropBeacon(c, result.reason)
    }

    if (result.beacon.kind === 'cls') {
      webVitalsCls.observe(
        { route_group: result.beacon.route_group, device: result.beacon.device },
        result.beacon.value
      )
    } else {
      webVitalsSeconds.observe(
        {
          name: result.beacon.name,
          route_group: result.beacon.route_group,
          device: result.beacon.device
        },
        result.beacon.valueSeconds
      )
    }

    return c.body(null, 204)
  })

  return router
}
