import { createRateLimitPolicy, type RateLimitPolicy } from '../../../lib/rateLimitPolicy'
import type { RedisClient } from '../../../types/redis.types'
import { INVITE_RATE_LIMIT_SPECS } from '../domain/sharingPolicy'
import type { ConsumeInviteRateLimit, InviteRateLimitBucket } from '../types'

/**
 * Fail-closed invite rate limiter backed by `createRateLimitPolicy` (`onUnavailable: 'fail-closed'`).
 * Missing, timed-out, or errored Redis always returns `unavailable` (HTTP 503, ADR-0005).
 */
export function createFailClosedInviteRateLimiter(
  redis: RedisClient | null | undefined
): ConsumeInviteRateLimit {
  const policies = new Map<InviteRateLimitBucket, RateLimitPolicy>()

  const getPolicy = (bucket: InviteRateLimitBucket): RateLimitPolicy => {
    let policy = policies.get(bucket)
    if (!policy) {
      const spec = INVITE_RATE_LIMIT_SPECS[bucket]
      policy = createRateLimitPolicy({
        points: spec.points,
        duration: spec.duration,
        keyPrefix: spec.keyPrefix,
        redis,
        onUnavailable: 'fail-closed'
      })
      policies.set(bucket, policy)
    }
    return policy
  }

  return async (bucket, key, points = 1) => {
    const decision = await getPolicy(bucket).consume(key, points)
    if (decision.kind === 'allowed') return { kind: 'allowed' }
    if (decision.kind === 'limited') return { kind: 'limited', retryAfter: decision.retryAfter }
    return { kind: 'unavailable' }
  }
}
