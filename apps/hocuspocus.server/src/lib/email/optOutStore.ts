import type { Logger } from 'pino'

import type { RedisClient } from '../../types/redis.types'
import {
  DAILY_REDIS_TIMEOUT_MS,
  DAILY_REDIS_TTL_SECONDS,
  runDailyRedisPipeline,
  utcDay,
  utcDayWindow
} from '../dailyRedisWindow'
import { emailLogger } from '../logger'
import { emailUnsubscribeActionsTotal } from '../metrics/rest'
import type { UnsubscribeAction } from '../unsubscribeToken'

const OPTOUT_KEY_PREFIX = 'email:optouts:'
export const OPTOUT_WINDOW_DAYS = 7

const GLOBAL_UNSUBSCRIBE_ACTIONS = new Set(['digest', 'mentions', 'replies', 'reactions', 'all'])
const processStartedAt = new Date().toISOString()

/** Aggregate unsubscribe breakdown read by Admin Delivery summary. */
export interface EmailUnsubscribeCounts {
  since: string
  unfollowDoc: number
  /** Global opt-outs: `digest`, `mentions`, `replies`, `reactions`, and `all`. */
  globalCategory: number
  weekly: number
  undo: number
}

function foldUnsubscribeAction(
  counts: EmailUnsubscribeCounts,
  action: string,
  count: number
): void {
  if (!Number.isFinite(count) || count <= 0) return
  if (action === 'unfollow_doc') counts.unfollowDoc += count
  else if (action === 'weekly') counts.weekly += count
  else if (action === 'undo') counts.undo += count
  else if (GLOBAL_UNSUBSCRIBE_ACTIONS.has(action)) counts.globalCategory += count
}

async function readProcessOptOutCounts(): Promise<EmailUnsubscribeCounts> {
  const { values } = await emailUnsubscribeActionsTotal.get()
  const counts: EmailUnsubscribeCounts = {
    since: processStartedAt,
    unfollowDoc: 0,
    globalCategory: 0,
    weekly: 0,
    undo: 0
  }
  for (const { labels, value } of values) {
    foldUnsubscribeAction(counts, String(labels.action), value)
  }
  return counts
}

export type OptOutCounts =
  | (EmailUnsubscribeCounts & { windowDays: number; source: 'redis' })
  | (EmailUnsubscribeCounts & { windowDays?: undefined; source: 'process' })

export interface OptOutStoreDeps {
  now?: () => Date
  timeoutMs?: number
  logger?: Pick<Logger, 'warn'>
  readProcessCounts?: () => Promise<EmailUnsubscribeCounts>
}

const optOutKey = (day: string): string => `${OPTOUT_KEY_PREFIX}${day}`

/**
 * Records an aggregate confirmed opt-out action into today's UTC Redis hash.
 * Zero PII: stores only the action name and integer count. Always fails open.
 */
export async function recordOptOutInRedis(
  redis: RedisClient | null,
  action: UnsubscribeAction,
  deps?: OptOutStoreDeps
): Promise<void> {
  const logger = deps?.logger ?? emailLogger
  const timeoutMs = deps?.timeoutMs ?? DAILY_REDIS_TIMEOUT_MS

  const outcome = await runDailyRedisPipeline(
    redis,
    (pipeline) => {
      const key = optOutKey(utcDay((deps?.now ?? (() => new Date()))()))
      pipeline.hincrby(key, action, 1).expire(key, DAILY_REDIS_TTL_SECONDS, 'NX')
    },
    { timeoutMs }
  )

  if (outcome.kind === 'timeout') {
    logger.warn({ action, timeoutMs }, 'Redis opt-out counter write timed out')
  } else if (outcome.kind === 'error') {
    logger.warn({ err: outcome.error, action }, 'Redis opt-out counter write failed')
  } else if (outcome.kind === 'unavailable' && outcome.reason === 'null-result') {
    logger.warn({ action }, 'Redis opt-out counter write returned null pipeline result')
  }
}

/**
 * Reads rolling 7-day (UTC) aggregate email opt-out counts from Redis.
 * Fails open to the process-local Prometheus counter if Redis is unavailable,
 * not ready, errors, or exceeds the latency budget.
 */
export async function readOptOutCounts7d(
  redis: RedisClient | null,
  deps?: OptOutStoreDeps
): Promise<OptOutCounts> {
  const fallback = async (): Promise<OptOutCounts> => ({
    ...(await (deps?.readProcessCounts ?? readProcessOptOutCounts)()),
    source: 'process'
  })

  const logger = deps?.logger ?? emailLogger
  const timeoutMs = deps?.timeoutMs ?? DAILY_REDIS_TIMEOUT_MS
  const days = utcDayWindow(OPTOUT_WINDOW_DAYS, (deps?.now ?? (() => new Date()))())

  const outcome = await runDailyRedisPipeline(
    redis,
    (pipeline) => {
      for (const day of days) {
        pipeline.hgetall(optOutKey(day))
      }
    },
    { timeoutMs }
  )

  if (outcome.kind !== 'ok') {
    if (outcome.kind === 'timeout') {
      logger.warn({ timeoutMs }, 'Redis opt-out counter read timed out')
    } else if (outcome.kind === 'error') {
      logger.warn({ err: outcome.error }, 'Redis opt-out counter read failed')
    } else if (outcome.reason === 'null-result') {
      logger.warn('Redis opt-out counter read returned null pipeline result')
    }
    return fallback()
  }

  const counts: EmailUnsubscribeCounts = {
    since: `${days[0]}T00:00:00.000Z`,
    unfollowDoc: 0,
    globalCategory: 0,
    weekly: 0,
    undo: 0
  }

  for (const [, raw] of outcome.results) {
    if (!raw || typeof raw !== 'object') continue
    for (const [action, rawCount] of Object.entries(raw as Record<string, string>)) {
      foldUnsubscribeAction(counts, action, Number(rawCount))
    }
  }

  return {
    ...counts,
    windowDays: OPTOUT_WINDOW_DAYS,
    source: 'redis'
  }
}
