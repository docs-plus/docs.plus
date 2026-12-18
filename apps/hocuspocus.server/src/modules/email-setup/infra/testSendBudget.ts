import type { Logger } from 'pino'

import { createRateLimitPolicy } from '../../../lib/rateLimitPolicy'
import type { RedisClient } from '../../../types/redis.types'
import type { TestSendBudget } from '../types'

/**
 * One test email per admin per minute. Fails closed, unlike the MCP budget:
 * with no Redis, or a slow one, nothing bounds a click loop on a real send.
 */
export const createTestSendBudget = (redis: RedisClient | null, logger: Logger): TestSendBudget => {
  const policy = createRateLimitPolicy({
    points: 1,
    duration: 60,
    keyPrefix: 'email-test-send',
    redis,
    onUnavailable: 'fail-closed',
    whenNoRedis: 'fail-closed',
    logger
  })

  return async (userId) => (await policy.consume(userId)).kind
}
