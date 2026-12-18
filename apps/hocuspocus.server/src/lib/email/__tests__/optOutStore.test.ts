import { describe, expect, test } from 'bun:test'

import type { RedisClient } from '../../../types/redis.types'
import { DAILY_REDIS_TIMEOUT_MS, DAILY_REDIS_TTL_SECONDS } from '../../dailyRedisWindow'
import {
  type EmailUnsubscribeCounts,
  OPTOUT_WINDOW_DAYS,
  readOptOutCounts7d,
  recordOptOutInRedis
} from '../optOutStore'

type PipelineCall = { op: string; args: unknown[] }

function createFakeRedis(opts: {
  status?: string
  execResult?: () => Promise<Array<[Error | null, unknown]> | null>
  throwOnPipeline?: Error
}) {
  const calls: PipelineCall[] = []
  const pipeline = {
    hincrby(key: string, field: string, increment: number) {
      calls.push({ op: 'hincrby', args: [key, field, increment] })
      return pipeline
    },
    expire(key: string, seconds: number, mode?: string) {
      calls.push({ op: 'expire', args: [key, seconds, mode] })
      return pipeline
    },
    hgetall(key: string) {
      calls.push({ op: 'hgetall', args: [key] })
      return pipeline
    },
    exec() {
      return opts.execResult ? opts.execResult() : Promise.resolve([])
    }
  }

  const redis = {
    status: opts.status ?? 'ready',
    pipeline() {
      if (opts.throwOnPipeline) throw opts.throwOnPipeline
      return pipeline
    }
  } as unknown as RedisClient

  return { redis, calls }
}

const silentLogger = () => {
  const warnings: unknown[][] = []
  return {
    warnings,
    logger: {
      warn: (...args: unknown[]) => {
        warnings.push(args)
      }
    }
  }
}

const PROCESS_FALLBACK: EmailUnsubscribeCounts = {
  since: '2026-12-18T00:00:00.000Z',
  unfollowDoc: 2,
  globalCategory: 5,
  weekly: 1,
  undo: 3
}

describe('optOutStore', () => {
  test('pipelines HINCRBY + EXPIRE 3024000 NX on UTC date key without PII', async () => {
    const { redis, calls } = createFakeRedis({
      execResult: async () => [
        [null, 1],
        [null, 1]
      ]
    })
    const { logger, warnings } = silentLogger()

    await recordOptOutInRedis(redis, 'unfollow_doc', {
      now: () => new Date('2026-12-18T23:45:00.000Z'),
      logger
    })

    expect(DAILY_REDIS_TTL_SECONDS).toBe(3_024_000)
    expect(DAILY_REDIS_TIMEOUT_MS).toBe(150)
    expect(calls).toEqual([
      { op: 'hincrby', args: ['email:optouts:2026-12-18', 'unfollow_doc', 1] },
      { op: 'expire', args: ['email:optouts:2026-12-18', 3_024_000, 'NX'] }
    ])
    expect(warnings).toHaveLength(0)
  })

  test('skips Redis writes when client is null or not ready, and fails open on errors/timeouts', async () => {
    const { logger, warnings } = silentLogger()

    await recordOptOutInRedis(null, 'digest', { logger })

    const notReady = createFakeRedis({ status: 'reconnecting' })
    await recordOptOutInRedis(notReady.redis, 'digest', { logger })
    expect(notReady.calls).toHaveLength(0)
    expect(warnings).toHaveLength(0)

    const throwing = createFakeRedis({
      execResult: async () => {
        throw new Error('ECONNRESET')
      }
    })
    await recordOptOutInRedis(throwing.redis, 'all', { logger })
    expect(warnings).toHaveLength(1)

    const commandError = createFakeRedis({
      execResult: async () => [
        [new Error('READONLY'), null],
        [null, 0]
      ]
    })
    await recordOptOutInRedis(commandError.redis, 'weekly', { logger })
    expect(warnings).toHaveLength(2)

    const slow = createFakeRedis({
      execResult: () => new Promise(() => {})
    })
    await recordOptOutInRedis(slow.redis, 'undo', { timeoutMs: 20, logger })
    expect(warnings).toHaveLength(3)
  })

  test('reads rolling 7 UTC calendar days and rolls GLOBAL_UNSUBSCRIBE_ACTIONS into globalCategory', async () => {
    const byDay: Record<string, Record<string, string>> = {
      'email:optouts:2026-12-28': { unfollow_doc: '2', digest: '3', mentions: '1' },
      'email:optouts:2026-12-30': { replies: '4', reactions: '2', weekly: '5' },
      'email:optouts:2027-01-01': { all: '6', undo: '2', unfollow_doc: '1', unknown_field: '99' },
      'email:optouts:2027-01-03': { digest: '1', bogus: 'NaN' }
    }
    const requestedKeys: string[] = []
    const { redis } = createFakeRedis({
      execResult: async () =>
        requestedKeys.map((key) => [null, byDay[key] ?? {}] as [Error | null, unknown])
    })
    const origPipeline = redis.pipeline.bind(redis)
    redis.pipeline = (() => {
      const p = origPipeline()
      const origHgetall = p.hgetall.bind(p)
      p.hgetall = ((key: string) => {
        requestedKeys.push(key)
        return origHgetall(key)
      }) as typeof p.hgetall
      return p
    }) as typeof redis.pipeline

    const result = await readOptOutCounts7d(redis, {
      now: () => new Date('2027-01-03T15:20:00.000Z'),
      readProcessCounts: async () => PROCESS_FALLBACK
    })

    expect(requestedKeys).toEqual([
      'email:optouts:2026-12-28',
      'email:optouts:2026-12-29',
      'email:optouts:2026-12-30',
      'email:optouts:2026-12-31',
      'email:optouts:2027-01-01',
      'email:optouts:2027-01-02',
      'email:optouts:2027-01-03'
    ])
    expect(result).toEqual({
      since: '2026-12-28T00:00:00.000Z',
      unfollowDoc: 3,
      globalCategory: 17, // 3 digest + 1 mentions + 4 replies + 2 reactions + 6 all + 1 digest
      weekly: 5,
      undo: 2,
      windowDays: OPTOUT_WINDOW_DAYS,
      source: 'redis'
    })
  })

  test('falls back to process counts when Redis is null, not ready, throws, errors, or times out', async () => {
    const readProcessCounts = async () => PROCESS_FALLBACK
    const { logger, warnings } = silentLogger()

    const expectedFallback = { ...PROCESS_FALLBACK, source: 'process' as const }

    // 1. Redis is null
    expect(await readOptOutCounts7d(null, { readProcessCounts, logger })).toEqual(expectedFallback)

    // 2. Redis is not ready
    const notReady = createFakeRedis({ status: 'connecting' })
    expect(await readOptOutCounts7d(notReady.redis, { readProcessCounts, logger })).toEqual(
      expectedFallback
    )
    expect(notReady.calls).toHaveLength(0)

    // 3. Redis throws on exec
    const rejected = createFakeRedis({
      execResult: async () => {
        throw new Error('socket closed')
      }
    })
    expect(await readOptOutCounts7d(rejected.redis, { readProcessCounts, logger })).toEqual(
      expectedFallback
    )

    // 4. Redis returns a command error inside pipeline
    const cmdError = createFakeRedis({
      execResult: async () => [[new Error('LOADING'), null]]
    })
    expect(await readOptOutCounts7d(cmdError.redis, { readProcessCounts, logger })).toEqual(
      expectedFallback
    )

    // 5. Redis exceeds timeout budget
    const slow = createFakeRedis({
      execResult: () => new Promise(() => {})
    })
    const started = Date.now()
    const timedOutResult = await readOptOutCounts7d(slow.redis, {
      timeoutMs: 25,
      readProcessCounts,
      logger
    })
    const elapsedMs = Date.now() - started
    expect(timedOutResult).toEqual(expectedFallback)
    expect(elapsedMs).toBeLessThan(150)

    // Null + not-ready do not spam warnings; rejected + cmdError + timeout each log one warning
    expect(warnings).toHaveLength(3)
  })
})
