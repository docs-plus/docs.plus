/**
 * Producer-only store BullMQ queues, claim-check state helpers, TTL refresh, and
 * dequeue-liveness probe. Never re-export worker or DLQ-drain modules from here.
 *
 * Queues and Redis client open lazily on first use so importing this module
 * opens zero Redis sockets.
 */

import type { Queue } from 'bullmq'

import type {
  DeadLetterJobData,
  EnqueueStoreDocumentParams,
  RedisClient,
  StoreDocumentData
} from '../types'
import { toBullMQConnection } from '../types/redis.types'
import { createLazyQueue } from './bullmqProducer'
import { queueLogger } from './logger'
import { bullmqConnectionOptions, createRedisConnection } from './redis'

export const STORE_JOB_ATTEMPTS = 5

// Queue connection (non-blocking operations). Tight command timeout on the
// producer only, so a slow-but-locked enqueue fails into the store hook's
// direct-DB fallback in seconds. Never lower the shared 60s REDIS_COMMAND_TIMEOUT.
let stateRedis: RedisClient | null | undefined

function tryGetStateRedis(): RedisClient | null {
  if (stateRedis !== undefined) return stateRedis
  stateRedis = createRedisConnection({ ...bullmqConnectionOptions, commandTimeout: 5000 })
  return stateRedis
}

function getStateRedis(): RedisClient {
  const client = tryGetStateRedis()
  if (!client) {
    queueLogger.error('Failed to create Redis connection for BullMQ Queue')
    throw new Error('Redis configuration required for queue operations')
  }
  return client
}

const getSharedQueueConnection = () => toBullMQConnection(tryGetStateRedis())

const storeDocumentQueue = createLazyQueue<StoreDocumentData>({
  name: 'store-documents',
  logger: queueLogger,
  getConnection: getSharedQueueConnection,
  defaultJobOptions: {
    attempts: STORE_JOB_ATTEMPTS,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    // BullMQ job keys carry no TTL, so volatile-lru can never evict them.
    // Bounded retention prevents Redis OOM; the DLQ keeps recovery payloads.
    removeOnComplete: {
      count: 100,
      age: 3600
    },
    removeOnFail: {
      count: 200,
      age: 7 * 24 * 3600
    }
  }
})

// Dead Letter Queue for permanently failed jobs. Nothing expires on its own;
// `drainStoreDeadLetterQueue`'s `job.remove()` is the only thing that clears entries.
const deadLetterQueue = createLazyQueue<DeadLetterJobData>({
  name: 'store-documents-dlq',
  logger: queueLogger,
  getConnection: getSharedQueueConnection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 500,
      age: 30 * 24 * 3600
    }
  }
})

export const getStoreDocumentQueue = (): Queue<StoreDocumentData> => storeDocumentQueue.get()
export const getDeadLetterQueue = (): Queue<DeadLetterJobData> => deadLetterQueue.get()

// Claim-check: raw Y.js buffers live in their own TTL'd Redis keys and the job carries
// only the reference. Covers the retry ladder (~30s) with wide margin.
const STATE_KEY_PREFIX = 'store-doc-state:'
const STATE_KEY_TTL_SECONDS = 3600

/** Reads a claim-check Yjs payload buffer from Redis (used by `storeDocumentWorker`). */
export const readStoreStateBuffer = (stateKey: string): Promise<Buffer | null> =>
  getStateRedis().getBuffer(stateKey)

/** Fire-and-forget delete of a consumed or dead-lettered claim-check key. */
export const deleteStoreStateKey = (stateKey: string): void => {
  tryGetStateRedis()
    ?.del(stateKey)
    .catch(() => {})
}

// Colon-free by contract: BullMQ reserves ':' as its Redis key separator and
// validateOptions throws on custom ids containing it — '-' joins, always.
export function buildStoreJobId(
  documentName: string,
  state: Uint8Array,
  forceKey?: string
): string {
  const timeWindow = Math.floor(Date.now() / 10000)
  const stateHash = Bun.hash(state).toString(36)
  const base = `doc-${documentName.replaceAll(':', '_')}-${timeWindow}-${state.byteLength}-${stateHash}`
  return forceKey ? `${base}-${forceKey.replaceAll(':', '_')}` : base
}

export async function enqueueStoreDocument(params: EnqueueStoreDocumentParams): Promise<void> {
  const queue = getStoreDocumentQueue()
  const redis = getStateRedis()

  // A finished job with this id makes BullMQ drop the add, so writing a state key
  // would only leave an orphan for an hour (#704). Live jobs still refresh the key.
  const existing = await queue.getJobState(params.jobId)
  if (existing === 'completed' || existing === 'failed') return

  const stateKey = STATE_KEY_PREFIX + params.jobId
  await redis.set(stateKey, params.state, 'EX', STATE_KEY_TTL_SECONDS)
  try {
    await queue.add(
      'store-document',
      {
        documentName: params.documentName,
        stateKey,
        context: params.context,
        commitMessage: params.commitMessage,
        trigger: params.trigger,
        triggeredBy: params.triggeredBy,
        ...(params.viaApp !== undefined ? { viaApp: params.viaApp } : {}),
        contributors: params.contributors
      },
      { jobId: params.jobId }
    )
  } catch (err) {
    // Fire-and-forget cleanup so a delete on a wedged Redis cannot mask the error.
    deleteStoreStateKey(stateKey)
    throw err
  }
}

// ioredis buffers every queued command until exec(), so EXPIREs go out in 1000-key chunks.
const TTL_REFRESH_CHUNK = 1000

/**
 * Re-arms claim-check TTLs for pending `wait` and `paused` jobs using `LRANGE`
 * (never `getJobs`, which cost +428 MB RSS on a 50k backlog).
 * Degrades cleanly to `0` when Redis is disabled in dev.
 */
export async function refreshPendingStateKeyTtls(): Promise<number> {
  const redis = tryGetStateRedis()
  if (!redis) return 0

  const queue = getStoreDocumentQueue()
  const [waiting, paused] = await Promise.all([
    redis.lrange(queue.toKey('wait'), 0, -1),
    redis.lrange(queue.toKey('paused'), 0, -1)
  ])
  const jobIds = waiting.concat(paused)

  let refreshed = 0
  for (let start = 0; start < jobIds.length; start += TTL_REFRESH_CHUNK) {
    const end = Math.min(start + TTL_REFRESH_CHUNK, jobIds.length)
    const pipeline = redis.pipeline()
    for (let i = start; i < end; i++) {
      pipeline.expire(STATE_KEY_PREFIX + jobIds[i], STATE_KEY_TTL_SECONDS)
    }
    const results = (await pipeline.exec()) ?? []
    refreshed += results.filter(([, result]) => result === 1).length
  }
  return refreshed
}

/**
 * Dequeue-liveness signal for worker `/health`: age of oldest `waiting` job, or `null`.
 * Degrades cleanly to `null` when Redis is disabled in dev.
 */
export async function getStoreQueueOldestWaitingAgeMs(): Promise<number | null> {
  if (!tryGetStateRedis()) return null
  const [oldest] = await getStoreDocumentQueue().getJobs(['waiting'], -1, -1)
  return oldest ? Date.now() - oldest.timestamp : null
}

/** Stops producer queues and disconnects the private queue Redis client on shutdown. */
export const closeQueues = async (): Promise<void> => {
  await Promise.all([storeDocumentQueue.close(), deadLetterQueue.close()])
  stateRedis?.disconnect()
  stateRedis = undefined
}
