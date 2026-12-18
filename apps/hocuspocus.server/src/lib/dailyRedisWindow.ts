import type { RedisClient } from '../types/redis.types'
import { TIMED_OUT, withinTimeout } from './withinTimeout'

/** Default retention for daily UTC telemetry keys (35 days, covering a 30-day window + slack). */
export const DAILY_REDIS_TTL_SECONDS = 35 * 24 * 60 * 60

/** Default per-pipeline latency cap so a stalled Redis socket never blocks request handlers. */
export const DAILY_REDIS_TIMEOUT_MS = 150

const MS_PER_DAY = 86_400_000

/** Formats a Date as its UTC calendar day (`YYYY-MM-DD`). */
export const utcDay = (date: Date): string => date.toISOString().slice(0, 10)

/** Returns `dayCount` rolling UTC calendar days ending on `now`, oldest first. */
export const utcDayWindow = (dayCount: number, now = new Date()): string[] => {
  const count = Number.isFinite(dayCount) ? Math.max(0, Math.floor(dayCount)) : 0
  return Array.from({ length: count }, (_, i) =>
    utcDay(new Date(now.getTime() - (count - 1 - i) * MS_PER_DAY))
  )
}

export type DailyPipelineOutcome =
  | { kind: 'ok'; results: [Error | null, unknown][] }
  | { kind: 'unavailable'; reason: 'not-ready' | 'null-result' }
  | { kind: 'timeout' }
  | { kind: 'error'; error: unknown }

/**
 * Executes a Redis pipeline for daily-UTC telemetry under a readiness gate and
 * bounded latency budget. Never throws: callers decide whether to log, fall back,
 * or rethrow based on the discriminated outcome.
 */
export async function runDailyRedisPipeline(
  redis: RedisClient | null,
  build: (pipeline: ReturnType<RedisClient['pipeline']>) => void,
  options?: { timeoutMs?: number }
): Promise<DailyPipelineOutcome> {
  if (!redis || redis.status !== 'ready') {
    return { kind: 'unavailable', reason: 'not-ready' }
  }

  const timeoutMs = options?.timeoutMs ?? DAILY_REDIS_TIMEOUT_MS

  try {
    const pipeline = redis.pipeline()
    build(pipeline)
    const results = await withinTimeout(pipeline.exec(), timeoutMs)
    if (results === TIMED_OUT) {
      return { kind: 'timeout' }
    }
    if (!results) {
      return { kind: 'unavailable', reason: 'null-result' }
    }
    const failed = results.find(([error]) => error)?.[0]
    if (failed) {
      return { kind: 'error', error: failed }
    }
    return { kind: 'ok', results }
  } catch (error) {
    return { kind: 'error', error }
  }
}
