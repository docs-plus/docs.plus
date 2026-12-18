/**
 * Worker-only BullMQ worker factory. Owns the dedicated blocking worker Redis
 * connection, retry-vs-terminal failure classification, job outcome metrics,
 * Sentry error capture, and Prometheus alert-series seeding.
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import { type Job, type Processor, UnrecoverableError, Worker, type WorkerOptions } from 'bullmq'
import type { Logger } from 'pino'

import { toBullMQConnection } from '../types/redis.types'
import { captureUnknown } from './instrument'
import { recordJobOutcome, seedWorkerQueueSeries } from './metrics/worker'
import { bullmqWorkerConnectionOptions, createRedisConnection } from './redis'

const STALLED_ERROR_RE = /stalled/i

/** Whether BullMQ moved the job straight to failed after exhausting `maxStalledCount`. */
export const isStalledJobError = (err: Error): boolean => STALLED_ERROR_RE.test(err.message)

export interface ManagedWorkerOptions<T, R> {
  queueName: string
  processor: Processor<T, R>
  logger: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>
  workerOptions: Omit<WorkerOptions, 'connection'>
  defaultAttempts?: number
  onActive?: (job: Job<T, R>) => void
  onCompleted?: (job: Job<T, R>, result: R) => void
  onFailed?: (job: Job<T, R> | undefined, err: Error, terminal: boolean) => void
  onStalled?: (jobId: string) => void
  optional?: boolean
  seedCompleted?: boolean
}

/**
 * Classifies whether a BullMQ `worker.on('failed')` event is terminal (will not
 * retry) versus an intermediate retry attempt. Stalled-out jobs fail with
 * `attemptsMade < attempts` and a plain `Error`, so checking `isStalledJobError`
 * ahead of `attemptsMade >= attempts` ensures permanent stall-outs count as `failed`.
 */
export function isTerminalJobFailure(
  job: Pick<Job, 'attemptsMade' | 'opts'> | undefined,
  err: Error,
  defaultAttempts = 1
): boolean {
  if (!job) return true
  const attempts = job.opts.attempts ?? defaultAttempts
  return (
    isStalledJobError(err) ||
    err instanceof UnrecoverableError ||
    err.name === 'UnrecoverableError' ||
    job.attemptsMade >= attempts
  )
}

/* eslint-disable no-redeclare */
export function createManagedWorker<T, R = unknown>(
  options: ManagedWorkerOptions<T, R> & { optional: true }
): Worker<T, R> | null
export function createManagedWorker<T, R = unknown>(
  options: ManagedWorkerOptions<T, R> & { optional?: false }
): Worker<T, R>
export function createManagedWorker<T, R = unknown>(
  options: ManagedWorkerOptions<T, R>
): Worker<T, R> | null {
  /* eslint-enable no-redeclare */
  const {
    queueName,
    processor,
    logger,
    workerOptions,
    defaultAttempts = 1,
    onActive,
    onCompleted,
    onFailed,
    onStalled,
    optional = false,
    seedCompleted = false
  } = options

  seedWorkerQueueSeries(queueName, { seedCompleted })

  const connection = toBullMQConnection(createRedisConnection(bullmqWorkerConnectionOptions))
  if (!connection) {
    if (optional) return null
    logger.error({ queue: queueName }, 'Failed to create Redis connection for BullMQ worker')
    throw new Error(`Redis configuration required for worker "${queueName}"`)
  }

  const worker = new Worker<T, R>(queueName, processor, { ...workerOptions, connection })

  if (onActive) {
    worker.on('active', (job) => onActive(job))
  }

  worker.on('completed', (job, result) => {
    recordJobOutcome(worker.name, 'completed', job)
    onCompleted?.(job, result)
  })

  worker.on('failed', (job, err) => {
    const terminal = isTerminalJobFailure(job, err, defaultAttempts)
    recordJobOutcome(worker.name, terminal ? 'failed' : 'retried')
    if (onFailed) {
      onFailed(job, err, terminal)
    } else {
      logger.warn({ jobId: job?.id, queue: queueName, terminal, err }, 'Worker job failed')
    }
  })

  worker.on('error', (err) => {
    logger.error({ err, queue: queueName }, 'Worker error')
    captureUnknown(err)
  })

  worker.on('stalled', (jobId) => {
    recordJobOutcome(worker.name, 'stalled')
    if (onStalled) {
      onStalled(jobId)
    } else {
      logger.warn({ jobId, queue: queueName }, 'Worker job stalled')
    }
  })

  return worker
}
