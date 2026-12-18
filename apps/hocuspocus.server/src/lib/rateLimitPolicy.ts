import type { Logger } from 'pino'
import { type RateLimiterAbstract, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible'

import type { RedisClient } from '../types/redis.types'
import { rateLimitFailOpenTotal } from './metrics/registry'
import { TIMED_OUT, withinTimeout } from './withinTimeout'

export type RateLimitUnavailablePolicy = 'fail-open' | 'fail-closed' | 'memory-fallback'

export type RateLimitFallbackReason = 'timeout' | 'store-error'

export type RateLimitDecision =
  | {
      kind: 'allowed'
      degraded: false
      remainingPoints: number
      msBeforeNext: number
      fallbackReason?: RateLimitFallbackReason
    }
  | { kind: 'allowed'; degraded: true; fallbackReason?: never }
  | {
      kind: 'limited'
      retryAfter: number
      msBeforeNext: number
      fallbackReason?: RateLimitFallbackReason
    }
  | { kind: 'unavailable'; reason: 'no-redis' | 'timeout' | 'store-error' }

export interface RateLimitPolicyOptions {
  points: number
  /** Window duration in seconds. */
  duration: number
  keyPrefix: string
  /** Redis client or lazy getter; a getter is retried until non-null (never caches `null`). */
  redis: RedisClient | null | undefined | (() => RedisClient | null | undefined)
  /** Required caller-chosen verdict when the Redis store errors or times out. */
  onUnavailable: RateLimitUnavailablePolicy
  /** Verdict when no Redis client is configured at boot; defaults to `onUnavailable`. */
  whenNoRedis?: RateLimitUnavailablePolicy
  /** Metric and outage-log bucket label; defaults to `keyPrefix`. */
  metricBucket?: string
  /** Cap for bounded fixed-window memory fallback; fails closed once full. */
  maxMemoryKeys?: number
  /** Optional logger for store outages; never logs raw keys (safe for IP-sensitive routes). */
  logger?: Logger
}

export interface RateLimitPolicy {
  consume: (key: string, points?: number) => Promise<RateLimitDecision>
  /** Non-consuming budget check (`readWithin`), honoring unavailable policy and fail-open metrics. */
  check: (key: string) => Promise<RateLimitDecision>
  /** Convenience boolean check over `check(key)`, used ahead of token verification on `/api/mcp`. */
  hasBudget: (key: string) => Promise<boolean>
}

type UnavailableOutcome =
  | { kind: 'unavailable'; reason: 'timeout' }
  | { kind: 'unavailable'; reason: 'store-error'; error: unknown }

type ConsumeOutcome =
  | { kind: 'allowed'; res: RateLimiterRes }
  | { kind: 'limited'; res: RateLimiterRes }
  | UnavailableOutcome

type ReadOutcome = { kind: 'read'; res: RateLimiterRes | null } | UnavailableOutcome

type MemoryDecision =
  | { kind: 'allowed'; degraded: false; remainingPoints: number; msBeforeNext: number }
  | { kind: 'limited'; retryAfter: number; msBeforeNext: number }

interface MemoryLimiter {
  consume: (key: string, cost: number) => MemoryDecision
  check: (key: string) => MemoryDecision
}

// A slow Redis is not a broken one, so the catch arm below never fires for it.
// The shared 60s REDIS_COMMAND_TIMEOUT is then the only bound on the caller.
// Measured p99 consume is 0.39ms. The budget clears the 100ms event-loop lag the
// SLO accepts and the 200ms first Redis reconnect delay, which 150ms did not.
const CONSUME_TIMEOUT_MS = 500
const DEFAULT_MAX_MEMORY_KEYS = 10_000

const consumeWithin = async (
  limiter: RateLimiterAbstract,
  key: string,
  points = 1
): Promise<ConsumeOutcome> => {
  try {
    const raced = await withinTimeout(limiter.consume(key, points), CONSUME_TIMEOUT_MS)
    if (raced === TIMED_OUT) return { kind: 'unavailable', reason: 'timeout' }
    return { kind: 'allowed', res: raced }
  } catch (rejRes: unknown) {
    // A RateLimiterRes rejection is the budget answer, not a fault: the slot is
    // spent. A store fault rejects with a plain Error instead, and there is no
    // insuranceLimiter to absorb it.
    if (rejRes instanceof RateLimiterRes) return { kind: 'limited', res: rejRes }
    return { kind: 'unavailable', reason: 'store-error', error: rejRes }
  }
}

/** A bounded `get`, which spends nothing. `res` is null for a key with no points spent yet. */
const readWithin = async (limiter: RateLimiterAbstract, key: string): Promise<ReadOutcome> => {
  try {
    const raced = await withinTimeout(limiter.get(key), CONSUME_TIMEOUT_MS)
    if (raced === TIMED_OUT) return { kind: 'unavailable', reason: 'timeout' }
    return { kind: 'read', res: raced }
  } catch (error: unknown) {
    return { kind: 'unavailable', reason: 'store-error', error }
  }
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

    check: (key) => {
      const now = Date.now()
      const current = buckets.get(key)
      if (!current || current.resetAt <= now) {
        if (current) buckets.delete(key)
        return {
          kind: 'allowed',
          degraded: false,
          remainingPoints: points,
          msBeforeNext: 0
        }
      }
      const msBeforeNext = Math.max(1, current.resetAt - now)
      if (current.count >= points) {
        return {
          kind: 'limited',
          retryAfter: Math.ceil(msBeforeNext / 1000) || durationSeconds,
          msBeforeNext
        }
      }
      return {
        kind: 'allowed',
        degraded: false,
        remainingPoints: Math.max(0, points - current.count),
        msBeforeNext
      }
    }
  }
}

/**
 * Deep rate-limit policy module over bounded Redis consume/read operations.
 * Every caller picks an explicit unavailable policy (`fail-open`, `fail-closed`, or `memory-fallback`).
 */
export const createRateLimitPolicy = (options: RateLimitPolicyOptions): RateLimitPolicy => {
  const { points, duration, keyPrefix, redis, onUnavailable, logger } = options
  const bucket = options.metricBucket ?? keyPrefix
  const noRedisPolicy = options.whenNoRedis ?? onUnavailable
  const needsMemory = onUnavailable === 'memory-fallback' || noRedisPolicy === 'memory-fallback'
  const memoryLimiter = needsMemory
    ? createBoundedMemoryLimiter(points, duration, options.maxMemoryKeys ?? DEFAULT_MAX_MEMORY_KEYS)
    : null

  const resolveRedis = typeof redis === 'function' ? redis : () => redis
  let limiter: RateLimiterRedis | null = null

  const getLimiter = (): RateLimiterRedis | null => {
    if (limiter) return limiter
    const storeClient = resolveRedis()
    if (!storeClient) return null
    limiter = new RateLimiterRedis({
      storeClient,
      points,
      duration,
      keyPrefix,
      execEvenly: false,
      insuranceLimiter: undefined
    })
    return limiter
  }

  const handleNoRedis = (runMemory: (ml: MemoryLimiter) => MemoryDecision): RateLimitDecision => {
    if (noRedisPolicy === 'fail-open') return { kind: 'allowed', degraded: true }
    if (noRedisPolicy === 'memory-fallback' && memoryLimiter) {
      return runMemory(memoryLimiter)
    }
    return { kind: 'unavailable', reason: 'no-redis' }
  }

  const handleUnavailable = (
    outcome: UnavailableOutcome,
    runMemory: (ml: MemoryLimiter) => MemoryDecision
  ): RateLimitDecision => {
    if (onUnavailable === 'fail-open') {
      rateLimitFailOpenTotal.inc({ reason: outcome.reason, bucket })
      if (logger) {
        if (outcome.reason === 'store-error') {
          logger.error(
            { err: outcome.error, bucket },
            'Rate limiter store failed, allowing the request'
          )
        } else {
          logger.warn(
            { bucket, timeoutMs: CONSUME_TIMEOUT_MS },
            'Rate limiter timed out, allowing the request'
          )
        }
      }
      return { kind: 'allowed', degraded: true }
    }

    if (logger) {
      logger.warn(
        outcome.reason === 'store-error'
          ? { err: outcome.error, bucket, reason: outcome.reason }
          : { bucket, reason: outcome.reason, timeoutMs: CONSUME_TIMEOUT_MS },
        onUnavailable === 'memory-fallback'
          ? 'Rate limiter unavailable, falling back to memory'
          : 'Rate limiter unavailable, failing closed'
      )
    }

    if (onUnavailable === 'memory-fallback' && memoryLimiter) {
      return { ...runMemory(memoryLimiter), fallbackReason: outcome.reason }
    }
    return { kind: 'unavailable', reason: outcome.reason }
  }

  const consume: RateLimitPolicy['consume'] = async (key, cost = 1) => {
    const activeLimiter = getLimiter()
    if (!activeLimiter) {
      return handleNoRedis((ml) => ml.consume(key, cost))
    }

    const outcome = await consumeWithin(activeLimiter, key, cost)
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

    return handleUnavailable(outcome, (ml) => ml.consume(key, cost))
  }

  const check: RateLimitPolicy['check'] = async (key) => {
    const activeLimiter = getLimiter()
    if (!activeLimiter) {
      return handleNoRedis((ml) => ml.check(key))
    }

    const outcome = await readWithin(activeLimiter, key)
    if (outcome.kind === 'read') {
      if (outcome.res === null) {
        return {
          kind: 'allowed',
          degraded: false,
          remainingPoints: points,
          msBeforeNext: 0
        }
      }
      if (outcome.res.remainingPoints > 0) {
        return {
          kind: 'allowed',
          degraded: false,
          remainingPoints: outcome.res.remainingPoints,
          msBeforeNext: outcome.res.msBeforeNext
        }
      }
      const retryAfter = Math.ceil(outcome.res.msBeforeNext / 1000) || duration
      return {
        kind: 'limited',
        retryAfter,
        msBeforeNext: outcome.res.msBeforeNext
      }
    }

    return handleUnavailable(outcome, (ml) => ml.check(key))
  }

  const hasBudget: RateLimitPolicy['hasBudget'] = async (key) =>
    (await check(key)).kind === 'allowed'

  return { consume, check, hasBudget }
}
