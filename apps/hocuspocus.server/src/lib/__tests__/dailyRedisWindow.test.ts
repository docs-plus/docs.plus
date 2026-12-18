import { describe, expect, test } from 'bun:test'

import type { RedisClient } from '../../types/redis.types'
import {
  DAILY_REDIS_TIMEOUT_MS,
  DAILY_REDIS_TTL_SECONDS,
  runDailyRedisPipeline,
  utcDay,
  utcDayWindow
} from '../dailyRedisWindow'

function createFakeRedis(opts: {
  status?: string
  execResult?: () => Promise<Array<[Error | null, unknown]> | null>
  throwOnPipeline?: Error
}) {
  let pipelineCalls = 0
  const commands: string[] = []
  const pipeline = {
    hgetall(key: string) {
      commands.push(`hgetall:${key}`)
      return pipeline
    },
    exec() {
      return opts.execResult ? opts.execResult() : Promise.resolve([])
    }
  }

  const redis = {
    status: opts.status ?? 'ready',
    pipeline() {
      pipelineCalls += 1
      if (opts.throwOnPipeline) throw opts.throwOnPipeline
      return pipeline
    }
  } as unknown as RedisClient

  return { redis, commands, getPipelineCalls: () => pipelineCalls }
}

describe('dailyRedisWindow', () => {
  test('formats UTC calendar days and rolling windows across month/year boundaries', () => {
    expect(DAILY_REDIS_TTL_SECONDS).toBe(3_024_000)
    expect(DAILY_REDIS_TIMEOUT_MS).toBe(150)

    const boundary = new Date('2027-01-02T23:59:59.999Z')
    expect(utcDay(boundary)).toBe('2027-01-02')
    expect(utcDayWindow(4, boundary)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02'
    ])
    expect(utcDayWindow(1, boundary)).toEqual(['2027-01-02'])
    expect(utcDayWindow(0, boundary)).toEqual([])
    expect(utcDayWindow(-3, boundary)).toEqual([])
  })

  test('returns unavailable(not-ready) when client is null or not ready without opening a pipeline', async () => {
    expect(await runDailyRedisPipeline(null, () => {})).toEqual({
      kind: 'unavailable',
      reason: 'not-ready'
    })

    const reconnecting = createFakeRedis({ status: 'reconnecting' })
    expect(await runDailyRedisPipeline(reconnecting.redis, () => {})).toEqual({
      kind: 'unavailable',
      reason: 'not-ready'
    })
    expect(reconnecting.getPipelineCalls()).toBe(0)
  })

  test('executes pipeline builder and returns ok with reply tuples', async () => {
    const fake = createFakeRedis({
      execResult: async () => [[null, { a: '1' }]]
    })

    const outcome = await runDailyRedisPipeline(fake.redis, (pipeline) => {
      pipeline.hgetall('telemetry:2027-01-02')
    })

    expect(fake.commands).toEqual(['hgetall:telemetry:2027-01-02'])
    expect(outcome).toEqual({ kind: 'ok', results: [[null, { a: '1' }]] })
  })

  test('maps null pipeline results, timeouts, command errors, and throws to discriminated outcomes', async () => {
    const nullResult = createFakeRedis({ execResult: async () => null })
    expect(await runDailyRedisPipeline(nullResult.redis, () => {})).toEqual({
      kind: 'unavailable',
      reason: 'null-result'
    })

    const stalled = createFakeRedis({ execResult: () => new Promise(() => {}) })
    const started = Date.now()
    const timedOut = await runDailyRedisPipeline(stalled.redis, () => {}, { timeoutMs: 20 })
    expect(timedOut).toEqual({ kind: 'timeout' })
    expect(Date.now() - started).toBeLessThan(150)

    const cmdErr = new Error('READONLY')
    const commandError = createFakeRedis({
      execResult: async () => [
        [null, 1],
        [cmdErr, null]
      ]
    })
    expect(await runDailyRedisPipeline(commandError.redis, () => {})).toEqual({
      kind: 'error',
      error: cmdErr
    })

    const rejectErr = new Error('ECONNRESET')
    const rejected = createFakeRedis({
      execResult: async () => {
        throw rejectErr
      }
    })
    expect(await runDailyRedisPipeline(rejected.redis, () => {})).toEqual({
      kind: 'error',
      error: rejectErr
    })

    const syncErr = new Error('pipeline init failed')
    const syncThrow = createFakeRedis({ throwOnPipeline: syncErr })
    expect(await runDailyRedisPipeline(syncThrow.redis, () => {})).toEqual({
      kind: 'error',
      error: syncErr
    })

    const buildErr = new Error('builder failed')
    const ready = createFakeRedis({})
    expect(
      await runDailyRedisPipeline(ready.redis, () => {
        throw buildErr
      })
    ).toEqual({ kind: 'error', error: buildErr })
  })
})
