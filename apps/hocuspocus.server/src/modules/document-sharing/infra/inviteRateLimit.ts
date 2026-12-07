import { RateLimiterRedis } from 'rate-limiter-flexible'

import { consumeWithin } from '../../../lib/consumeWithin'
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
 * Fail-closed invite rate limiter backed by `consumeWithin` + `RateLimiterRedis`.
 * Missing, timed-out, or errored Redis always returns `unavailable` (HTTP 503).
 */
export function createFailClosedInviteRateLimiter(
  redis: RedisClient | null | undefined
): ConsumeInviteRateLimit {
  const limiters = new Map<InviteRateLimitBucket, RateLimiterRedis>()

  const getLimiter = (bucket: InviteRateLimitBucket): RateLimiterRedis | null => {
    if (!redis) return null
    let limiter = limiters.get(bucket)
    if (!limiter) {
      const spec = BUCKET_SPECS[bucket]
      limiter = new RateLimiterRedis({
        storeClient: redis,
        points: spec.points,
        duration: spec.duration,
        keyPrefix: spec.keyPrefix,
        execEvenly: false
      })
      limiters.set(bucket, limiter)
    }
    return limiter
  }

  return async (bucket, key, points = 1) => {
    const limiter = getLimiter(bucket)
    if (!limiter) return { kind: 'unavailable' }

    const outcome = await consumeWithin(limiter, key, points)
    if (outcome.kind === 'allowed') return { kind: 'allowed' }
    if (outcome.kind === 'limited') {
      const spec = BUCKET_SPECS[bucket]
      const retryAfter = Math.ceil(outcome.res.msBeforeNext / 1000) || spec.duration
      return { kind: 'limited', retryAfter }
    }
    return { kind: 'unavailable' }
  }
}
