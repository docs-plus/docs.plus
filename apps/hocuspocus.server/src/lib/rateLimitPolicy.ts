import type { Logger } from 'pino'
import { RateLimiterRedis } from 'rate-limiter-flexible'

import type { RedisClient } from '../types/redis.types'
import { CONSUME_TIMEOUT_MS, consumeWithin, readWithin } from './consumeWithin'
import { rateLimitFailOpenTotal } from './metrics'

export type RateLimitUnavailablePolicy = 'fail-open' | 'fail-closed' | 'memory-fallback'

export type RateLimitDecision =
  | { kind: 'allowed'; degraded: false; remainingPoints: number; msBeforeNext: number }
  | { kind: 'allowed'; degraded: true }
  | { kind: 'limited'; retryAfter: number; msBeforeNext: number }
  | { kind: 'unavailable'; reason: 'no-redis' | 'timeout' | 'store-error' }

export interface RateLimitPolicyOptions {
  points: number
  /** Window duration in seconds. */
  duration: number
  keyPrefix: string
  redis: RedisClient | null | undefined
  /** Required caller-chosen verdict when the Redis store errors or times out. */
  onUnavailable: RateLimitUnavailablePolicy
  /** Verdict when no Redis client is configured at boot; defaults to `onUnavailable`. */
  whenNoRedis?: RateLimitUnavailablePolicy
  /** Cap for bounded fixed-window memory fallback; fails closed once full. */
  maxMemoryKeys?: number
  /** Optional logger for store outages; never logs raw keys (safe for IP-sensitive routes). */
  logger?: Logger
}

export interface RateLimitPolicy {
  consume: (key: string, points?: number) => Promise<RateLimitDecision>
  /** Non-consuming budget check (`readWithin`), used ahead of token verification on `/api/mcp`. */
  hasBudget: (key: string) => Promise<boolean>
}

const DEFAULT_MAX_MEMORY_KEYS = 10_000

interface MemoryLimiter {
  consume: (key: string, cost: number) => RateLimitDecision
  hasBudget: (key: string) => boolean
}

// Fixed-window map with no per-key timers. Prunes expired keys at cap and fails closed when full.
const createBoundedMemoryLimiter = (
  points: number,
  durationSeconds: number,
  maxKeys: number
): MemoryLimiter => {
  const durationMs = durationSeconds * 1_000
  const buckets = new Map<string, { count: number; resetAt: number }>()

  return {
    consume: (key, cost) => {
      const now = Date.now()
      const current = buckets.get(key)
      if (current && current.resetAt > now) {
        const msBeforeNext = Math.max(1, current.resetAt - now)
        if (current.count + cost > points) {
          return {
            kind: 'limited',
            retryAfter: Math.ceil(msBeforeNext / 1000) || durationSeconds,
            msBeforeNext
          }
        }
        current.count += cost
        return {
          kind: 'allowed',
          degraded: false,
          remainingPoints: Math.max(0, points - current.count),
          msBeforeNext
        }
      }

      if (current) {
        buckets.delete(key)
      }

      if (cost > points) {
        return {
          kind: 'limited',
          retryAfter: durationSeconds,
          msBeforeNext: durationMs
        }
      }

      if (buckets.size >= maxKeys) {
        for (const [entryKey, entry] of buckets) {
          if (entry.resetAt <= now) {
            buckets.delete(entryKey)
          }
        }
        if (buckets.size >= maxKeys) {
          return {
            kind: 'limited',
            retryAfter: durationSeconds,
            msBeforeNext: durationMs
          }
        }
      }

      buckets.set(key, { count: cost, resetAt: now + durationMs })
      return {
        kind: 'allowed',
        degraded: false,
        remainingPoints: Math.max(0, points - cost),
        msBeforeNext: durationMs
      }
    },

    hasBudget: (key) => {
      const current = buckets.get(key)
      if (!current || current.resetAt <= Date.now()) return true
      return current.count < points
    }
  }
}

/**
 * Deep rate-limit policy module over `consumeWithin` / `readWithin`.
 * Every caller picks an explicit unavailable policy (`fail-open`, `fail-closed`, or `memory-fallback`).
 */
export const createRateLimitPolicy = (options: RateLimitPolicyOptions): RateLimitPolicy => {
  const { points, duration, keyPrefix, redis, onUnavailable, logger } = options
  const noRedisPolicy = options.whenNoRedis ?? onUnavailable
  const needsMemory = onUnavailable === 'memory-fallback' || noRedisPolicy === 'memory-fallback'
  const memoryLimiter = needsMemory
    ? createBoundedMemoryLimiter(points, duration, options.maxMemoryKeys ?? DEFAULT_MAX_MEMORY_KEYS)
    : null

  const limiter = redis
    ? new RateLimiterRedis({
        storeClient: redis,
        points,
        duration,
        keyPrefix,
        execEvenly: false,
        insuranceLimiter: undefined
      })
    : null

  const consume: RateLimitPolicy['consume'] = async (key, cost = 1) => {
    if (!limiter) {
      if (noRedisPolicy === 'fail-open') return { kind: 'allowed', degraded: true }
      if (noRedisPolicy === 'memory-fallback' && memoryLimiter) {
        return memoryLimiter.consume(key, cost)
      }
      return { kind: 'unavailable', reason: 'no-redis' }
    }

    const outcome = await consumeWithin(limiter, key, cost)
    if (outcome.kind === 'allowed') {
      return {
        kind: 'allowed',
        degraded: false,
        remainingPoints: outcome.res.remainingPoints,
        msBeforeNext: outcome.res.msBeforeNext
      }
    }
    if (outcome.kind === 'limited') {
      const retryAfter = Math.ceil(outcome.res.msBeforeNext / 1000) || duration
      return {
        kind: 'limited',
        retryAfter,
        msBeforeNext: outcome.res.msBeforeNext
      }
    }

    if (onUnavailable === 'fail-open') {
      rateLimitFailOpenTotal.inc({ reason: outcome.reason, bucket: keyPrefix })
      if (logger) {
        if (outcome.reason === 'store-error') {
          logger.error(
            { err: outcome.error, bucket: keyPrefix },
            'Rate limiter store failed, allowing the request'
          )
        } else {
          logger.warn(
            { bucket: keyPrefix, timeoutMs: CONSUME_TIMEOUT_MS },
            'Rate limiter timed out, allowing the request'
          )
        }
      }
      return { kind: 'allowed', degraded: true }
    }

    if (logger) {
      logger.warn(
        outcome.reason === 'store-error'
          ? { err: outcome.error, bucket: keyPrefix, reason: outcome.reason }
          : { bucket: keyPrefix, reason: outcome.reason, timeoutMs: CONSUME_TIMEOUT_MS },
        onUnavailable === 'memory-fallback'
          ? 'Rate limiter unavailable, falling back to memory'
          : 'Rate limiter unavailable, failing closed'
      )
    }

    if (onUnavailable === 'memory-fallback' && memoryLimiter) {
      return memoryLimiter.consume(key, cost)
    }
    return { kind: 'unavailable', reason: outcome.reason }
  }

  const hasBudget: RateLimitPolicy['hasBudget'] = async (key) => {
    if (!limiter) {
      if (noRedisPolicy === 'fail-open') return true
      if (noRedisPolicy === 'memory-fallback' && memoryLimiter) {
        return memoryLimiter.hasBudget(key)
      }
      return false
    }

    const outcome = await readWithin(limiter, key)
    if (outcome.kind === 'read') {
      return outcome.res === null || outcome.res.remainingPoints > 0
    }

    if (onUnavailable === 'fail-open') {
      rateLimitFailOpenTotal.inc({ reason: outcome.reason, bucket: keyPrefix })
      return true
    }
    if (onUnavailable === 'memory-fallback' && memoryLimiter) {
      return memoryLimiter.hasBudget(key)
    }
    return false
  }

  return { consume, hasBudget }
}
