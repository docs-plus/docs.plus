import type { Logger } from 'pino'

import {
  DAILY_REDIS_TIMEOUT_MS,
  DAILY_REDIS_TTL_SECONDS,
  runDailyRedisPipeline,
  utcDay,
  utcDayWindow
} from '../../../lib/dailyRedisWindow'
import type { RedisClient } from '../../../types/redis.types'
import type { McpUsage, RecordUsage } from '../types'

export const MCP_USAGE_MAX_DAYS = 35

const keysFor = (day: string) => ({
  usage: `mcp:usage:${day}`,
  clients: `mcp:clients:${day}`,
  callers: `mcp:callers:${day}`
})

/** Counts only: tool, outcome, app and a distinct-caller estimate. Never arguments or text. */
export const createUsageRecorder = (
  redis: RedisClient | null,
  logger: Pick<Logger, 'warn'>,
  options?: { now?: () => Date; timeoutMs?: number }
): RecordUsage => {
  if (!redis) return () => {}
  const timeoutMs = options?.timeoutMs ?? DAILY_REDIS_TIMEOUT_MS
  return ({ tool, outcome, clientId, sub }) => {
    // `run()` calls this in a `finally`, so it stays fire-and-forget and never throws.
    void runDailyRedisPipeline(
      redis,
      (pipeline) => {
        const keys = keysFor(utcDay((options?.now ?? (() => new Date()))()))
        pipeline
          .hincrby(keys.usage, `${tool}:${outcome}`, 1)
          .hincrby(keys.clients, clientId, 1)
          .pfadd(keys.callers, sub)
          .expire(keys.usage, DAILY_REDIS_TTL_SECONDS, 'NX')
          .expire(keys.clients, DAILY_REDIS_TTL_SECONDS, 'NX')
          .expire(keys.callers, DAILY_REDIS_TTL_SECONDS, 'NX')
      },
      { timeoutMs }
    ).then((result) => {
      if (result.kind === 'timeout') {
        logger.warn({ timeoutMs }, 'MCP usage count timed out')
      } else if (result.kind === 'error') {
        logger.warn({ err: result.error }, 'MCP usage count failed')
      } else if (result.kind === 'unavailable' && result.reason === 'null-result') {
        logger.warn('MCP usage count returned null pipeline result')
      }
    })
  }
}

/**
 * Null when Redis is missing, not ready, or returns a null pipeline result so the page never
 * shows zeros as real data. Throws on timeout or command/transport error so `adminMcp.service.ts`
 * never caches zeros and never hangs past the latency cap.
 */
export const readMcpUsage = async (
  redis: RedisClient | null,
  dayCount: number,
  now = new Date(),
  options?: { timeoutMs?: number }
): Promise<McpUsage | null> => {
  const days = utcDayWindow(dayCount, now)
  const timeoutMs = options?.timeoutMs ?? DAILY_REDIS_TIMEOUT_MS

  const outcome = await runDailyRedisPipeline(
    redis,
    (pipeline) => {
      for (const day of days) {
        const keys = keysFor(day)
        pipeline.hgetall(keys.usage).hgetall(keys.clients).pfcount(keys.callers)
      }
      if (days.length > 0) {
        pipeline.pfcount(...days.map((day) => keysFor(day).callers))
      }
    },
    { timeoutMs }
  )

  if (outcome.kind === 'unavailable') return null
  if (outcome.kind === 'timeout') {
    throw new Error(`Redis MCP usage read timed out after ${timeoutMs}ms`)
  }
  if (outcome.kind === 'error') {
    throw outcome.error
  }

  const { results } = outcome
  const value = (index: number) => results[index]?.[1]
  const tools = new Map<string, number>()
  const clientCalls: Record<string, number> = {}
  const perDay = days.map((day, i) => {
    const usage = (value(i * 3) ?? {}) as Record<string, string>
    const clients = (value(i * 3 + 1) ?? {}) as Record<string, string>
    let calls = 0
    for (const [field, count] of Object.entries(usage)) {
      calls += Number(count)
      tools.set(field, (tools.get(field) ?? 0) + Number(count))
    }
    for (const [clientId, count] of Object.entries(clients)) {
      clientCalls[clientId] = (clientCalls[clientId] ?? 0) + Number(count)
    }
    return { day, calls, callers: Number(value(i * 3 + 2)) }
  })

  return {
    days: perDay,
    callers: days.length > 0 ? Number(value(days.length * 3)) : 0,
    tools: [...tools].map(([field, calls]) => {
      const split = field.lastIndexOf(':')
      return { tool: field.slice(0, split), outcome: field.slice(split + 1), calls }
    }),
    clientCalls
  }
}
