import { describe, expect, test } from 'bun:test'

import { DAILY_REDIS_TTL_SECONDS } from '../../../../lib/dailyRedisWindow'
import type { RedisClient } from '../../../../types/redis.types'
import { createUsageRecorder, readMcpUsage } from '../../infra/usageStore'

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
    pfadd(key: string, ...elements: string[]) {
      calls.push({ op: 'pfadd', args: [key, ...elements] })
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
    pfcount(...keys: string[]) {
      calls.push({ op: 'pfcount', args: keys })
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

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 35))

describe('mcp usageStore', () => {
  test('createUsageRecorder pipelines daily UTC keys with 35d NX TTL and logs warnings without throwing', async () => {
    const okRedis = createFakeRedis({
      execResult: async () => [
        [null, 1],
        [null, 1],
        [null, 1],
        [null, 1],
        [null, 1],
        [null, 1]
      ]
    })
    const { logger, warnings } = silentLogger()

    const record = createUsageRecorder(okRedis.redis, logger, {
      now: () => new Date('2027-01-03T18:00:00.000Z')
    })
    record({ tool: 'get_document', outcome: 'ok', clientId: 'app-1', sub: 'user-1' })
    await flushMicrotasks()

    expect(okRedis.calls).toEqual([
      { op: 'hincrby', args: ['mcp:usage:2027-01-03', 'get_document:ok', 1] },
      { op: 'hincrby', args: ['mcp:clients:2027-01-03', 'app-1', 1] },
      { op: 'pfadd', args: ['mcp:callers:2027-01-03', 'user-1'] },
      { op: 'expire', args: ['mcp:usage:2027-01-03', DAILY_REDIS_TTL_SECONDS, 'NX'] },
      { op: 'expire', args: ['mcp:clients:2027-01-03', DAILY_REDIS_TTL_SECONDS, 'NX'] },
      { op: 'expire', args: ['mcp:callers:2027-01-03', DAILY_REDIS_TTL_SECONDS, 'NX'] }
    ])
    expect(warnings).toHaveLength(0)

    // Not-ready client queues nothing and emits no warning
    const notReady = createFakeRedis({ status: 'reconnecting' })
    createUsageRecorder(
      notReady.redis,
      logger
    )({
      tool: 'get_document',
      outcome: 'ok',
      clientId: 'app-1',
      sub: 'user-1'
    })
    await flushMicrotasks()
    expect(notReady.calls).toHaveLength(0)
    expect(warnings).toHaveLength(0)

    // Stalled Redis write warns after timeoutMs instead of hanging
    const stalled = createFakeRedis({ execResult: () => new Promise(() => {}) })
    createUsageRecorder(stalled.redis, logger, { timeoutMs: 15 })({
      tool: 'get_document',
      outcome: 'ok',
      clientId: 'app-1',
      sub: 'user-1'
    })
    await flushMicrotasks()
    expect(warnings).toHaveLength(1)
  })

  test('readMcpUsage aggregates rolling UTC window across days', async () => {
    const fake = createFakeRedis({
      execResult: async () => [
        // Day 1: 2027-01-02
        [null, { 'get_document:ok': '3', 'edit_document:error': '1' }],
        [null, { 'app-a': '4' }],
        [null, 2],
        // Day 2: 2027-01-03
        [null, { 'get_document:ok': '2' }],
        [null, { 'app-a': '1', 'app-b': '1' }],
        [null, 1],
        // Window distinct callers
        [null, 3]
      ]
    })

    const usage = await readMcpUsage(fake.redis, 2, new Date('2027-01-03T12:00:00.000Z'))

    expect(fake.calls).toEqual([
      { op: 'hgetall', args: ['mcp:usage:2027-01-02'] },
      { op: 'hgetall', args: ['mcp:clients:2027-01-02'] },
      { op: 'pfcount', args: ['mcp:callers:2027-01-02'] },
      { op: 'hgetall', args: ['mcp:usage:2027-01-03'] },
      { op: 'hgetall', args: ['mcp:clients:2027-01-03'] },
      { op: 'pfcount', args: ['mcp:callers:2027-01-03'] },
      { op: 'pfcount', args: ['mcp:callers:2027-01-02', 'mcp:callers:2027-01-03'] }
    ])
    expect(usage).toEqual({
      days: [
        { day: '2027-01-02', calls: 4, callers: 2 },
        { day: '2027-01-03', calls: 2, callers: 1 }
      ],
      callers: 3,
      tools: [
        { tool: 'get_document', outcome: 'ok', calls: 5 },
        { tool: 'edit_document', outcome: 'error', calls: 1 }
      ],
      clientCalls: { 'app-a': 5, 'app-b': 1 }
    })
  })

  test('readMcpUsage returns null when Redis is null, not ready, or returns null pipeline result', async () => {
    expect(await readMcpUsage(null, 7)).toBeNull()

    const notReady = createFakeRedis({ status: 'reconnecting' })
    expect(await readMcpUsage(notReady.redis, 7)).toBeNull()
    expect(notReady.calls).toHaveLength(0)

    const nullPipeline = createFakeRedis({ execResult: async () => null })
    expect(await readMcpUsage(nullPipeline.redis, 7)).toBeNull()
  })

  test('readMcpUsage throws promptly on Redis timeout and command/transport errors instead of hanging 60s', async () => {
    const stalled = createFakeRedis({ execResult: () => new Promise(() => {}) })
    const started = Date.now()
    await expect(
      readMcpUsage(stalled.redis, 7, new Date('2027-01-03T12:00:00.000Z'), { timeoutMs: 25 })
    ).rejects.toThrow('timed out after 25ms')
    expect(Date.now() - started).toBeLessThan(150)

    const cmdError = createFakeRedis({
      execResult: async () => [[new Error('LOADING'), null]]
    })
    await expect(readMcpUsage(cmdError.redis, 1)).rejects.toThrow('LOADING')

    const rejected = createFakeRedis({
      execResult: async () => {
        throw new Error('ECONNRESET')
      }
    })
    await expect(readMcpUsage(rejected.redis, 1)).rejects.toThrow('ECONNRESET')
  })
})
