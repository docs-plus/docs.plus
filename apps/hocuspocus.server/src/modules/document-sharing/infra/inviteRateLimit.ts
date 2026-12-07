import { createRateLimitPolicy, type RateLimitPolicy } from '../../../lib/rateLimitPolicy'
import type { RedisClient } from '../../../types/redis.types'
import {
  type ConsumeInviteRateLimit,
  type InviteRateLimitBucket,
  MAX_EMAIL_INVITES_PER_HOUR
} from '../types'

interface BucketSpec {
  points: number
  duration: number
  keyPrefix: string
}

const BUCKET_SPECS: Readonly<Record<InviteRateLimitBucket, BucketSpec>> = {
  linkReset: { points: 10, duration: 3600, keyPrefix: 'rl-invite-link-reset' },
  preview: { points: 30, duration: 60, keyPrefix: 'rl-invite-preview' },
  redeem: { points: 10, duration: 60, keyPrefix: 'rl-invite-redeem' },
  emailInvite: {
    points: MAX_EMAIL_INVITES_PER_HOUR,
    duration: 3600,
    keyPrefix: 'rl-invite-email-recipients'
  },
  emailResend: { points: 1, duration: 300, keyPrefix: 'rl-invite-email-resend' }
}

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
      const spec = BUCKET_SPECS[bucket]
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
