import { EventEmitter } from 'node:events'

import { UnrecoverableError } from 'bullmq'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { Logger } from 'pino'

import type { BullMQConnection } from '../../types/redis.types'
import { createLazyQueue, getMonitoredQueues } from '../bullmqProducer'
import { isStalledJobError, isTerminalJobFailure } from '../bullmqWorker'
import * as instrument from '../instrument'
import { TRASH_PURGE_QUEUE_NAME } from '../metrics/registry'
import { jobsTotal, seedWorkerAlertSeries, seedWorkerQueueSeries } from '../metrics/worker'
import { closeQueues, getStoreQueueOldestWaitingAgeMs, refreshPendingStateKeyTtls } from '../queue'

const createStubLogger = () => {
  const errors: unknown[][] = []
  const logger = {
    info: () => {},
    warn: () => {},
    error: (...args: unknown[]) => {
      errors.push(args)
    },
    debug: () => {}
  } as unknown as Logger
  return { logger, errors }
}

/**
 * Minimal in-memory ioredis stand-in accepted by BullMQ's `Queue` constructor
 * without opening a TCP socket or requiring a live Redis server.
 */
const createFakeRedisConnection = () => {
  const emitter = new EventEmitter()
  const fake = Object.assign(emitter, {
    status: 'ready',
    options: { host: '127.0.0.1', port: 6379, maxRetriesPerRequest: null },
    defineCommand: () => {},
    info: async () => 'redis_version:7.2.0\r\n',
    quit: async () => 'OK',
    disconnect: () => {},
    duplicate: () => fake
  })
  return fake as unknown as BullMQConnection
}

describe('bullmqProducer — createLazyQueue & monitored registry', () => {
  test('opens lazily, returns null for optional queues without Redis, and throws for required ones', () => {
    const { logger } = createStubLogger()
    let calls = 0

    const optionalQ = createLazyQueue({
      name: 'test-optional-no-redis',
      logger,
      optional: true,
      monitor: false,
      getConnection: () => {
        calls += 1
        return null
      }
    })
    expect(calls).toBe(0)
    expect(optionalQ.peek()).toBeNull()
    expect(optionalQ.get()).toBeNull()
    expect(calls).toBe(1)

    const requiredQ = createLazyQueue({
      name: 'test-required-no-redis',
      logger,
      monitor: false,
      getConnection: () => null
    })
    expect(() => requiredQ.get()).toThrow(
      'Redis configuration required for queue "test-required-no-redis"'
    )
  })

  test('close() is idempotent, nulls the cached reference, and allows clean re-creation', async () => {
    const { logger } = createStubLogger()
    let connectionCalls = 0

    const managed = createLazyQueue({
      name: 'test-idempotent-close',
      logger,
      monitor: false,
      getConnection: () => {
        connectionCalls += 1
        return createFakeRedisConnection()
      }
    })

    // Closing before first use is a no-op and opens no connection.
    await managed.close()
    expect(connectionCalls).toBe(0)

    const first = managed.get()
    expect(managed.peek()).toBe(first)
    expect(managed.get()).toBe(first)
    expect(connectionCalls).toBe(1)

    let closeCalls = 0
    const closeSpy = spyOn(first, 'close').mockImplementation(async () => {
      closeCalls += 1
    })

    await managed.close()
    await managed.close()
    expect(closeCalls).toBe(1)
    expect(managed.peek()).toBeNull()
    closeSpy.mockRestore()

    const second = managed.get()
    expect(second).not.toBe(first)
    expect(connectionCalls).toBe(2)
    spyOn(second, 'close').mockImplementation(async () => {})
    await managed.close()
    expect(managed.peek()).toBeNull()
  })

  test('attaches queue error listener that logs and forwards to captureUnknown', async () => {
    const { logger, errors } = createStubLogger()
    const captureSpy = spyOn(instrument, 'captureUnknown').mockImplementation(() => '')

    const managed = createLazyQueue({
      name: 'test-error-capture',
      logger,
      monitor: false,
      getConnection: createFakeRedisConnection
    })
    const queue = managed.get()
    const boom = new Error('redis hiccup')
    queue.emit('error', boom)

    expect(errors).toHaveLength(1)
    expect(captureSpy).toHaveBeenCalledWith(boom)

    captureSpy.mockRestore()
    spyOn(queue, 'close').mockImplementation(async () => {})
    await managed.close()
  })

  test('getMonitoredQueues respects dynamic monitor predicates without opening disabled queues', async () => {
    const { logger } = createStubLogger()
    let enabled = false
    let opened = 0

    const gated = createLazyQueue({
      name: 'test-gated-monitor',
      logger,
      monitor: () => enabled,
      getConnection: () => {
        opened += 1
        return createFakeRedisConnection()
      }
    })

    try {
      expect(getMonitoredQueues().some((q) => q.name === 'test-gated-monitor')).toBe(false)
      expect(opened).toBe(0)

      enabled = true
      const active = getMonitoredQueues()
      expect(active.some((q) => q.name === 'test-gated-monitor')).toBe(true)
      expect(opened).toBe(1)
    } finally {
      enabled = false
      const instance = gated.peek()
      if (instance) {
        spyOn(instance, 'close').mockImplementation(async () => {})
        await gated.close()
      }
    }
  })
})

describe('bullmqWorker — isTerminalJobFailure & queue alert series seeding', () => {
  test('splits intermediate retries from terminal failures, UnrecoverableError, and missing jobs', () => {
    const transient = new Error('db timeout')
    const unrecoverable = new UnrecoverableError('bad payload')
    const namedUnrecoverable = Object.assign(new Error('manual'), { name: 'UnrecoverableError' })

    expect(isTerminalJobFailure({ attemptsMade: 1, opts: { attempts: 3 } }, transient, 1)).toBe(
      false
    )
    expect(isTerminalJobFailure({ attemptsMade: 2, opts: { attempts: 3 } }, transient, 1)).toBe(
      false
    )
    expect(isTerminalJobFailure({ attemptsMade: 3, opts: { attempts: 3 } }, transient, 1)).toBe(
      true
    )

    // Falls back to defaultAttempts when job.opts.attempts is omitted.
    expect(isTerminalJobFailure({ attemptsMade: 1, opts: {} }, transient, 2)).toBe(false)
    expect(isTerminalJobFailure({ attemptsMade: 2, opts: {} }, transient, 2)).toBe(true)

    // UnrecoverableError is always terminal regardless of remaining attempts.
    expect(isTerminalJobFailure({ attemptsMade: 1, opts: { attempts: 5 } }, unrecoverable, 5)).toBe(
      true
    )
    expect(
      isTerminalJobFailure({ attemptsMade: 1, opts: { attempts: 5 } }, namedUnrecoverable, 5)
    ).toBe(true)

    // Missing job is always treated as terminal.
    expect(isTerminalJobFailure(undefined, transient, 5)).toBe(true)

    // BullMQ stalled-out jobs fail with attemptsMade < attempts and a plain Error.
    const stalled = new Error('job stalled more than allowable limit')
    expect(isStalledJobError(stalled)).toBe(true)
    expect(isStalledJobError(transient)).toBe(false)
    expect(isTerminalJobFailure({ attemptsMade: 1, opts: { attempts: 6 } }, stalled, 6)).toBe(true)
  })

  test('seedWorkerQueueSeries and seedWorkerAlertSeries seed trash-purge and retried/failed series', async () => {
    seedWorkerQueueSeries('custom-queue-test')
    seedWorkerQueueSeries('custom-queue-completed', { seedCompleted: true })
    seedWorkerAlertSeries()

    const { values } = await jobsTotal.get()
    const hasSeries = (queue: string, status: string) =>
      values.some((v) => v.labels.queue === queue && v.labels.status === status)

    expect(hasSeries('custom-queue-test', 'failed')).toBe(true)
    expect(hasSeries('custom-queue-test', 'retried')).toBe(true)
    expect(hasSeries('custom-queue-test', 'completed')).toBe(false)
    expect(hasSeries('custom-queue-completed', 'completed')).toBe(true)

    expect(hasSeries(TRASH_PURGE_QUEUE_NAME, 'failed')).toBe(true)
    expect(hasSeries(TRASH_PURGE_QUEUE_NAME, 'retried')).toBe(true)
  })
})

describe('queue.ts — dev degradation when Redis is disabled', () => {
  const savedHost = process.env.REDIS_HOST
  const savedPort = process.env.REDIS_PORT

  afterEach(async () => {
    await closeQueues()
    if (savedHost === undefined) delete process.env.REDIS_HOST
    else process.env.REDIS_HOST = savedHost
    if (savedPort === undefined) delete process.env.REDIS_PORT
    else process.env.REDIS_PORT = savedPort
  })

  test('getStoreQueueOldestWaitingAgeMs and refreshPendingStateKeyTtls degrade cleanly without Redis', async () => {
    await closeQueues()
    delete process.env.REDIS_HOST
    delete process.env.REDIS_PORT

    expect(await getStoreQueueOldestWaitingAgeMs()).toBeNull()
    expect(await refreshPendingStateKeyTtls()).toBe(0)
  })
})
