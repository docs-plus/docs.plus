import { describe, expect, test } from 'bun:test'

import type { RedisClient } from '../../types/redis.types'
import { rateLimitFailOpenTotal } from '../metrics/registry'
import { createRateLimitPolicy } from '../rateLimitPolicy'

function makeStubRedis(opts?: {
  failOnRead?: boolean
  failOnWrite?: boolean
  hangWrite?: boolean
}) {
  const counts = new Map<string, number>()
  const ttls = new Map<string, number>()
  let defineCommandCalls = 0

  const client = {
    defineCommand: () => {
      defineCommandCalls += 1
    },
    rlflxIncr: async (args: [string, string, string, string, string]) => {
      if (opts?.hangWrite) return new Promise(() => {})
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
    getDefineCommandCalls: () => defineCommandCalls,
    setCount: (prefix: string, id: string, value: number, ttlMs = 30_000) => {
      counts.set(`${prefix}:${id}`, value)
      ttls.set(`${prefix}:${id}`, ttlMs)
    }
  }
}

async function readFailOpenMetric(bucket: string, reason: string): Promise<number> {
  const metric = await rateLimitFailOpenTotal.get()
  return (
    metric.values.find((v) => v.labels.bucket === bucket && v.labels.reason === reason)?.value ?? 0
  )
}

describe('createRateLimitPolicy', () => {
  test('lazy redis getter retries while null, then caches RateLimiterRedis once non-null', async () => {
    const stub = makeStubRedis()
    let current: RedisClient | null = null

    const policy = createRateLimitPolicy({
      points: 2,
      duration: 60,
      keyPrefix: 'rl-lazy-test',
      redis: () => current,
      onUnavailable: 'fail-closed'
    })

    expect(await policy.consume('k1')).toEqual({ kind: 'unavailable', reason: 'no-redis' })
    expect(await policy.check('k1')).toEqual({ kind: 'unavailable', reason: 'no-redis' })
    expect(await policy.hasBudget('k1')).toBe(false)

    current = stub.client
    const first = await policy.consume('k1')
    expect(first.kind).toBe('allowed')
    const second = await policy.consume('k1')
    expect(second.kind).toBe('allowed')
    const third = await policy.consume('k1')
    expect(third.kind).toBe('limited')
    expect(stub.getDefineCommandCalls()).toBe(1)
  })

  test('memory-fallback sets fallbackReason only on Redis outages, never on no-redis', async () => {
    const noRedisPolicy = createRateLimitPolicy({
      points: 1,
      duration: 60,
      keyPrefix: 'rl-mem-noredis',
      redis: null,
      onUnavailable: 'memory-fallback',
      whenNoRedis: 'memory-fallback'
    })

    const noRedisAllowed = await noRedisPolicy.consume('doc-1')
    expect(noRedisAllowed.kind).toBe('allowed')
    if (noRedisAllowed.kind === 'allowed') {
      expect(noRedisAllowed.fallbackReason).toBeUndefined()
    }

    const noRedisLimited = await noRedisPolicy.consume('doc-1')
    expect(noRedisLimited.kind).toBe('limited')
    if (noRedisLimited.kind === 'limited') {
      expect(noRedisLimited.fallbackReason).toBeUndefined()
    }

    const failing = makeStubRedis({ failOnWrite: true, failOnRead: true })
    const outagePolicy = createRateLimitPolicy({
      points: 1,
      duration: 60,
      keyPrefix: 'rl-mem-outage',
      redis: failing.client,
      onUnavailable: 'memory-fallback',
      whenNoRedis: 'memory-fallback'
    })

    const outageAllowed = await outagePolicy.consume('doc-2')
    expect(outageAllowed.kind).toBe('allowed')
    if (outageAllowed.kind === 'allowed') {
      expect(outageAllowed.fallbackReason).toBe('store-error')
    }

    const outageCheck = await outagePolicy.check('doc-2')
    expect(outageCheck.kind).toBe('limited')
    if (outageCheck.kind === 'limited') {
      expect(outageCheck.fallbackReason).toBe('store-error')
    }

    const outageLimited = await outagePolicy.consume('doc-2')
    expect(outageLimited.kind).toBe('limited')
    if (outageLimited.kind === 'limited') {
      expect(outageLimited.fallbackReason).toBe('store-error')
    }
  })

  test('check reads budget without consuming, returns retryAfter when exhausted, and counts fail-open under metricBucket', async () => {
    const stub = makeStubRedis()
    const policy = createRateLimitPolicy({
      points: 2,
      duration: 60,
      keyPrefix: 'rl-check-prefix',
      metricBucket: 'custom-check-bucket',
      redis: stub.client,
      onUnavailable: 'fail-open'
    })

    const empty = await policy.check('ip-1')
    expect(empty).toEqual({
      kind: 'allowed',
      degraded: false,
      remainingPoints: 2,
      msBeforeNext: 0
    })
    expect(await policy.hasBudget('ip-1')).toBe(true)

    stub.setCount('rl-check-prefix', 'ip-1', 2, 12_500)
    const exhausted = await policy.check('ip-1')
    expect(exhausted).toEqual({
      kind: 'limited',
      retryAfter: 13,
      msBeforeNext: 12_500
    })
    expect(await policy.hasBudget('ip-1')).toBe(false)

    const failing = makeStubRedis({ failOnRead: true, failOnWrite: true })
    const failingPolicy = createRateLimitPolicy({
      points: 2,
      duration: 60,
      keyPrefix: 'rl-check-prefix',
      metricBucket: 'custom-check-bucket',
      redis: failing.client,
      onUnavailable: 'fail-open'
    })

    const before = await readFailOpenMetric('custom-check-bucket', 'store-error')
    expect(await failingPolicy.check('ip-2')).toEqual({ kind: 'allowed', degraded: true })
    expect(await failingPolicy.consume('ip-2')).toEqual({ kind: 'allowed', degraded: true })
    expect(await readFailOpenMetric('custom-check-bucket', 'store-error')).toBe(before + 2)
  })
})
