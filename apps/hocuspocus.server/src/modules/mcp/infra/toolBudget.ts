import type { Logger } from 'pino'

import { createRateLimitPolicy } from '../../../lib/rateLimitPolicy'
import type { RedisClient } from '../../../types/redis.types'
import type { CallerBudget } from '../types'

const MCP_CALLS_PER_MINUTE = 60
// Well above the tool budget: a host may send `initialize` or `tools/list` around each tool
// call. It bounds abuse far below the edge limit, not normal use.
export const MCP_REQUESTS_PER_MINUTE = 300

/**
 * Keyed on the subject, never the address: every hosted Claude call arrives
 * from one Anthropic range. Fails open, like the global limiter.
 */
const createCallerBudget = (
  redis: RedisClient | null,
  logger: Logger,
  points: number,
  keyPrefix: string
): CallerBudget => {
  const policy = createRateLimitPolicy({
    points,
    duration: 60,
    keyPrefix,
    redis,
    onUnavailable: 'fail-open',
    logger
  })

  return async (sub) => {
    const decision = await policy.consume(sub)
    if (decision.kind === 'limited') {
      return {
        ok: false,
        retryAfter: decision.retryAfter,
        limit: points,
        msBeforeNext: decision.msBeforeNext
      }
    }
    return { ok: true }
  }
}

/** Spent inside each tool's `run` wrapper. */
export const createToolBudget = (redis: RedisClient | null, logger: Logger): CallerBudget =>
  createCallerBudget(redis, logger, MCP_CALLS_PER_MINUTE, 'mcp-sub')

/** Spent by every authenticated transport request, `initialize` and `tools/list` included (#551). */
export const createRequestBudget = (redis: RedisClient | null, logger: Logger): CallerBudget =>
  createCallerBudget(redis, logger, MCP_REQUESTS_PER_MINUTE, 'mcp-req')
