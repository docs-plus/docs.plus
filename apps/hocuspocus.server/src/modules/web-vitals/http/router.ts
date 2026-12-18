import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { clientAddress } from '../../../lib/clientAddress'
import { httpLogger } from '../../../lib/logger'
import {
  webVitalsCls,
  webVitalsDroppedTotal,
  type WebVitalsDropReason,
  webVitalsSeconds
} from '../../../lib/metrics/rest'
import { createRateLimitPolicy } from '../../../lib/rateLimitPolicy'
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

export const createRouter = (deps: InitDeps): Hono => {
  const router = new Hono()
  const allowedOrigins = new Set(deps.allowedOrigins.map((origin) => origin.replace(/\/+$/, '')))
  // Fail closed on Redis outages (with privacy-safe warn logging: zero IP/UA/beacon metadata),
  // and use the bounded in-memory limiter when no Redis client is configured.
  const beaconPolicy = createRateLimitPolicy({
    points: WEB_VITALS_RATE_LIMIT_POINTS,
    duration: WEB_VITALS_RATE_LIMIT_DURATION_S,
    keyPrefix: WEB_VITALS_RATE_LIMIT_PREFIX,
    redis: deps.redis,
    onUnavailable: 'fail-closed',
    whenNoRedis: 'memory-fallback',
    maxMemoryKeys: MAX_MEMORY_KEYS,
    logger: deps.logger ?? httpLogger
  })

  const originGate: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('Origin')
    if (!origin || !allowedOrigins.has(origin)) {
      return dropBeacon(c, 'origin')
    }
    return next()
  }

  const rateLimitGate: MiddlewareHandler = async (c, next) => {
    const key = clientAddress(c) ?? 'direct'
    const decision = await beaconPolicy.consume(key)
    if (decision.kind !== 'allowed') {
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
