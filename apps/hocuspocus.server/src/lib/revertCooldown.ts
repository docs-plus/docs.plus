import type { RedisClient } from '../types/redis.types'
import { revertCooldownTotal } from './metrics/ws'
import { createRateLimitPolicy } from './rateLimitPolicy'

/**
 * One revert per document per window, shared across replicas. A revert runs six
 * whole-document traversals and appends a permanent backup row, and any registered
 * user with write access can send one. Anonymous sign-in is off, so a visitor cannot.
 */
export const REVERT_COOLDOWN_MS = 2000

export interface RevertCooldown {
  coolingDown: (documentId: string) => Promise<boolean>
}

/**
 * Redis holds the budget so every replica shares one floor; a per-process Map
 * divided the real cooldown by the replica count. The bounded memory fallback
 * survives for outages and no-Redis deploys so reverts are never unthrottled.
 */
export const createRevertCooldown = (redis: RedisClient | null): RevertCooldown => {
  const policy = createRateLimitPolicy({
    points: 1,
    duration: REVERT_COOLDOWN_MS / 1000,
    keyPrefix: 'revert-cooldown',
    redis,
    onUnavailable: 'memory-fallback',
    whenNoRedis: 'memory-fallback'
  })

  const coolingDown = async (documentId: string): Promise<boolean> => {
    const decision = await policy.consume(documentId)
    if (decision.kind === 'unavailable') {
      revertCooldownTotal.inc({
        outcome: decision.reason === 'no-redis' ? 'limited' : `degraded-${decision.reason}`
      })
      return true
    }

    const outcome = decision.fallbackReason ? `degraded-${decision.fallbackReason}` : decision.kind
    revertCooldownTotal.inc({ outcome })
    return decision.kind === 'limited'
  }

  return { coolingDown }
}
