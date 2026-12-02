/**
 * Redis-backed runtime digest settings. Kept separate from pure `digest.ts`
 * so digest shaping/grouping stays zero-infra.
 */

import type { RedisClient } from '../../types'
import {
  DEFAULT_DIGEST_MAX_KB,
  DIGEST_MAX_KB_MAX,
  DIGEST_MAX_KB_MIN,
  type DigestGrouping
} from './digest'

const GROUPING_KEY = 'email:digest-grouping'
const MAX_KB_KEY = 'email:digest-max-kb'

/** Missing Redis or an unknown value stays on adaptive `'auto'` grouping. */
export async function readDigestGrouping(redis: RedisClient | null): Promise<DigestGrouping> {
  if (!redis) return 'auto'
  try {
    const value = await redis.get(GROUPING_KEY)
    if (value === 'document' || value === 'aggregate' || value === 'auto') return value
    return 'auto'
  } catch {
    return 'auto'
  }
}

/** A missing or unreadable value stays at 90 KB, under Gmail's clip threshold. */
export async function readDigestMaxKb(redis: RedisClient | null): Promise<number> {
  if (!redis) return DEFAULT_DIGEST_MAX_KB
  try {
    const value = Number(await redis.get(MAX_KB_KEY))
    if (!Number.isInteger(value) || value < DIGEST_MAX_KB_MIN || value > DIGEST_MAX_KB_MAX) {
      return DEFAULT_DIGEST_MAX_KB
    }
    return value
  } catch {
    return DEFAULT_DIGEST_MAX_KB
  }
}

export async function writeDigestMaxKb(redis: RedisClient, maxKb: number): Promise<void> {
  await redis.set(MAX_KB_KEY, String(maxKb))
}

export async function writeDigestGrouping(
  redis: RedisClient,
  grouping: DigestGrouping
): Promise<void> {
  await redis.set(GROUPING_KEY, grouping)
}
