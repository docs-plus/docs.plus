/**
 * Producer-only lazy BullMQ queue factory and monitored-queue registry.
 * Imports ZERO BullMQ `Worker` and ZERO Prisma so `rest-api`, WS, worker, and
 * pure unit tests can import producers without opening Redis sockets at import.
 */

import { type JobsOptions, Queue } from 'bullmq'
import type { Logger } from 'pino'

import { type BullMQConnection, toBullMQConnection } from '../types/redis.types'
import { captureUnknown } from './instrument'
import { bullmqConnectionOptions, createRedisConnection } from './redis'

export interface LazyQueueOptions {
  name: string
  logger: Pick<Logger, 'warn' | 'error'>
  defaultJobOptions?: JobsOptions
  commandTimeoutMs?: number
  optional?: boolean
  getConnection?: () => BullMQConnection | null
  monitor?: boolean | (() => boolean)
}

export interface RequiredLazyQueue<T> {
  readonly name: string
  get: () => Queue<T>
  peek: () => Queue<T> | null
  close: () => Promise<void>
}

export interface OptionalLazyQueue<T> {
  readonly name: string
  get: () => Queue<T> | null
  peek: () => Queue<T> | null
  close: () => Promise<void>
}

interface MonitoredEntry {
  monitor: boolean | (() => boolean)
  resolve: () => Queue | null
}

const monitoredEntries: MonitoredEntry[] = []

/** Resolves all currently enabled monitored queues (lazy-opening only enabled ones). */
export function getMonitoredQueues(): Queue[] {
  const queues: Queue[] = []
  for (const entry of monitoredEntries) {
    const enabled = typeof entry.monitor === 'function' ? entry.monitor() : entry.monitor
    if (!enabled) continue
    const queue = entry.resolve()
    if (queue) queues.push(queue)
  }
  return queues
}

/* eslint-disable no-redeclare */
export function createLazyQueue<T>(
  options: LazyQueueOptions & { optional: true }
): OptionalLazyQueue<T>
export function createLazyQueue<T>(
  options: LazyQueueOptions & { optional?: false }
): RequiredLazyQueue<T>
export function createLazyQueue<T>(
  options: LazyQueueOptions
): RequiredLazyQueue<T> | OptionalLazyQueue<T> {
  /* eslint-enable no-redeclare */
  const {
    name,
    logger,
    defaultJobOptions,
    commandTimeoutMs = 5000,
    optional = false,
    getConnection,
    monitor = true
  } = options

  let instance: Queue<T> | null = null

  const openOrNull = (): Queue<T> | null => {
    if (instance) return instance
    const connection = getConnection
      ? getConnection()
      : toBullMQConnection(
          createRedisConnection({ ...bullmqConnectionOptions, commandTimeout: commandTimeoutMs })
        )
    if (!connection) return null
    const queue = new Queue<T>(name, { connection, defaultJobOptions })
    queue.on('error', (err: Error) => {
      logger.error({ err, queue: name }, 'Queue error')
      captureUnknown(err)
    })
    instance = queue
    return queue
  }

  const get = (): Queue<T> | null => {
    const queue = openOrNull()
    if (!queue && !optional) {
      logger.error({ queue: name }, 'Failed to create Redis connection for BullMQ queue')
      throw new Error(`Redis configuration required for queue "${name}"`)
    }
    return queue
  }

  const close = async (): Promise<void> => {
    const current = instance
    if (!current) return
    instance = null
    await current.close()
  }

  if (monitor !== false) {
    monitoredEntries.push({ monitor, resolve: openOrNull })
  }

  return {
    name,
    get,
    peek: () => instance,
    close
  }
}
