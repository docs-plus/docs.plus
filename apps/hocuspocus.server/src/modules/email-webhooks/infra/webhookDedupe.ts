import { createHash } from 'node:crypto'

import type { RedisClient } from '../../../types/redis.types'

export type DedupeClaim = 'claimed' | 'pending' | 'done'

export interface WebhookDedupe {
  /** Throws on a Redis error, so the caller answers 5xx and nothing is written unclaimed. */
  claim(svixId: string, email: string): Promise<DedupeClaim>
  markDone(svixId: string, email: string): Promise<void>
  release(svixId: string, email: string): Promise<void>
}

export const PENDING_TTL_SECONDS = 60
// Svix retries for ~27 h. Keep the done marker for 36 h so late retries never double-record.
export const DONE_TTL_SECONDS = 36 * 60 * 60

const emailHash = (email: string): string =>
  createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex').slice(0, 24)

const keyOf = (svixId: string, email: string): string =>
  `email:webhook:${svixId}:${emailHash(email)}`

/**
 * Three states per (svix-id, recipient): absent, `pending` while one request
 * records it, and `done`. Keying per recipient prevents a partial multi-recipient
 * failure from re-recording already-persisted bounces on Svix retry. Not
 * `withRedisLease`: that runs the work unleased on a Redis error and has no done
 * state. With no Redis at all there is no dedupe.
 */
export function createWebhookDedupe(redis: RedisClient | null): WebhookDedupe {
  if (!redis) {
    return {
      claim: async () => 'claimed',
      markDone: async () => {},
      release: async () => {}
    }
  }

  return {
    async claim(svixId, email) {
      const key = keyOf(svixId, email)
      if ((await redis.set(key, 'pending', 'EX', PENDING_TTL_SECONDS, 'NX')) === 'OK') {
        return 'claimed'
      }
      // A key that expired between the two calls reads as pending; the retry claims it.
      return (await redis.get(key)) === 'done' ? 'done' : 'pending'
    },
    async markDone(svixId, email) {
      await redis.set(keyOf(svixId, email), 'done', 'EX', DONE_TTL_SECONDS)
    },
    async release(svixId, email) {
      await redis.del(keyOf(svixId, email))
    }
  }
}
