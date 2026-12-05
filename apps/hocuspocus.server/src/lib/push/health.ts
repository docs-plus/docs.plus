/**
 * Push gateway health & worker VAPID status publishing.
 *
 * Imports ZERO `web-push`, `ssrf`, or `supabase` so `rest-api` admin routes
 * can read push health without bundling worker push-dispatch code.
 */

import { config } from '../../config/env'
import type { PrismaClient } from '../../generated/prisma/client'
import type { RedisClient } from '../../types'
import type { PushGatewayHealth, VapidStatus } from '../../types/push.types'
import { pushLogger } from '../logger'
import { getRedisClient } from '../redis'

export const PUSH_VAPID_STATUS_REDIS_KEY = 'push:worker:vapid-status'
export const PUSH_VAPID_STATUS_TTL_S = 90

function isVapidStatus(value: string | null): value is VapidStatus {
  return value === 'ready' || value === 'off' || value === 'invalid'
}

/** Publishes worker VAPID readiness to Redis so rest-api admin health reflects the worker. */
export async function publishPushVapidStatus(
  status: VapidStatus,
  redis: Pick<RedisClient, 'set'> | null = getRedisClient()
): Promise<void> {
  if (!redis) return
  try {
    await redis.set(PUSH_VAPID_STATUS_REDIS_KEY, status, 'EX', PUSH_VAPID_STATUS_TTL_S)
  } catch (err) {
    pushLogger.warn({ err }, 'Failed to publish push VAPID status to Redis')
  }
}

/**
 * Push gateway health for Admin Delivery and worker `/health`.
 * Reads the worker's published VAPID status from Redis (falling back to `localStatus`
 * or `'off'`) and computes 1-hour volume directly from `PushSentLog`.
 */
export async function getPushGatewayHealth(
  prisma: Pick<PrismaClient, 'pushSentLog'>,
  options?: { localStatus?: VapidStatus; redis?: Pick<RedisClient, 'get'> | null }
): Promise<PushGatewayHealth> {
  const redis = options && 'redis' in options ? options.redis : getRedisClient()
  const fallbackStatus: VapidStatus = options?.localStatus ?? 'off'
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000)

  const [redisResult, sentLastHour] = await Promise.all([
    redis
      ? redis
          .get(PUSH_VAPID_STATUS_REDIS_KEY)
          .then((remote) => ({ reachable: true, remote }))
          .catch((err) => {
            pushLogger.warn({ err }, 'Failed to read push VAPID status from Redis')
            return { reachable: false, remote: null }
          })
      : Promise.resolve({ reachable: false, remote: null }),
    prisma.pushSentLog.count({
      where: { sentAt: { gte: oneHourAgo } }
    })
  ])

  const resolvedStatus: VapidStatus = isVapidStatus(redisResult.remote)
    ? redisResult.remote
    : fallbackStatus

  return {
    vapid_configured: resolvedStatus === 'ready',
    vapid_status: resolvedStatus,
    vapid_subject: config.push.vapid.subject || null,
    queue_connected: redisResult.reachable,
    pending_jobs: 0,
    failed_jobs: 0,
    sent_last_hour: sentLastHour
  }
}
