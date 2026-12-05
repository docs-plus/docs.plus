/**
 * Producer-only store BullMQ queues, claim-check state helpers, TTL refresh, and
 * dequeue-liveness probe. Never re-export worker or DLQ-drain modules from here.
 */

import { Queue } from 'bullmq'

import type { DeadLetterJobData, EnqueueStoreDocumentParams, StoreDocumentData } from '../types'
import { toBullMQConnection } from '../types/redis.types'
import { captureUnknown } from './instrument'
import { queueLogger } from './logger'
import { bullmqConnectionOptions, createRedisConnection } from './redis'

// Queue connection (non-blocking operations). Tight command timeout on the
// producer only, so a slow-but-locked enqueue fails into the store hook's
// direct-DB fallback in seconds. Never lower the shared 60s REDIS_COMMAND_TIMEOUT.
const redisClient = createRedisConnection({ ...bullmqConnectionOptions, commandTimeout: 5000 })
const queueConnection = toBullMQConnection(redisClient)

if (!redisClient || !queueConnection) {
  queueLogger.error('Failed to create Redis connection for BullMQ Queue')
  throw new Error('Redis configuration required for queue operations')
}

// Non-null alias: the throw above guarantees it, but the narrowing does not
// survive into the closures below.
const stateRedis = redisClient

export const StoreDocumentQueue = new Queue<StoreDocumentData>('store-documents', {
  connection: queueConnection,
  defaultJobOptions: {
    attempts: 5,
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
export const DeadLetterQueue = new Queue<DeadLetterJobData>('store-documents-dlq', {
  connection: queueConnection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 500,
      age: 30 * 24 * 3600
    }
  }
})

// Only 'error' is wired here; job lifecycle events ride the Worker in storeDocumentWorker.ts.
StoreDocumentQueue.on('error', (err: Error) => {
  queueLogger.error({ err }, 'Queue error')
  captureUnknown(err)
})

// Claim-check: raw Y.js buffers live in their own TTL'd Redis keys and the job carries
// only the reference. Covers the retry ladder (~30s) with wide margin.
const STATE_KEY_PREFIX = 'store-doc-state:'
const STATE_KEY_TTL_SECONDS = 3600

/** Reads a claim-check Yjs payload buffer from Redis (used by `storeDocumentWorker`). */
export const readStoreStateBuffer = (stateKey: string): Promise<Buffer | null> =>
  stateRedis.getBuffer(stateKey)

/** Fire-and-forget delete of a consumed or dead-lettered claim-check key. */
export const deleteStoreStateKey = (stateKey: string): void => {
  stateRedis.del(stateKey).catch(() => {})
}

// Colon-free by contract: BullMQ reserves ':' as its Redis key separator and
// validateOptions throws on custom ids containing it — '-' joins, always.
export function buildStoreJobId(documentName: string, state: Uint8Array): string {
  const timeWindow = Math.floor(Date.now() / 10000)
  const stateHash = Bun.hash(state).toString(36)
  return `doc-${documentName.replaceAll(':', '_')}-${timeWindow}-${state.byteLength}-${stateHash}`
}

export async function enqueueStoreDocument(params: EnqueueStoreDocumentParams): Promise<void> {
  // A finished job with this id makes BullMQ drop the add, so writing a state key
  // would only leave an orphan for an hour (#704). Live jobs still refresh the key.
  const existing = await StoreDocumentQueue.getJobState(params.jobId)
  if (existing === 'completed' || existing === 'failed') return

  const stateKey = STATE_KEY_PREFIX + params.jobId
  await stateRedis.set(stateKey, params.state, 'EX', STATE_KEY_TTL_SECONDS)
  try {
    await StoreDocumentQueue.add(
      'store-document',
      {
        documentName: params.documentName,
        stateKey,
        context: params.context,
        commitMessage: params.commitMessage,
        trigger: params.trigger,
        triggeredBy: params.triggeredBy,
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
 */
export async function refreshPendingStateKeyTtls(): Promise<number> {
  const [waiting, paused] = await Promise.all([
    stateRedis.lrange(StoreDocumentQueue.toKey('wait'), 0, -1),
    stateRedis.lrange(StoreDocumentQueue.toKey('paused'), 0, -1)
  ])
  const jobIds = waiting.concat(paused)

  let refreshed = 0
  for (let start = 0; start < jobIds.length; start += TTL_REFRESH_CHUNK) {
    const end = Math.min(start + TTL_REFRESH_CHUNK, jobIds.length)
    const pipeline = stateRedis.pipeline()
    for (let i = start; i < end; i++) {
      pipeline.expire(STATE_KEY_PREFIX + jobIds[i], STATE_KEY_TTL_SECONDS)
    }
    const results = (await pipeline.exec()) ?? []
    refreshed += results.filter(([, result]) => result === 1).length
  }
  return refreshed
}

/** Dequeue-liveness signal for worker `/health`: age of oldest `waiting` job, or `null`. */
export async function getStoreQueueOldestWaitingAgeMs(): Promise<number | null> {
  const [oldest] = await StoreDocumentQueue.getJobs(['waiting'], -1, -1)
  return oldest ? Date.now() - oldest.timestamp : null
}

/** Stops producer queues on shutdown; shared ioredis sockets are reaped on exit. */
export const closeQueues = async () => {
  await Promise.all([StoreDocumentQueue.close(), DeadLetterQueue.close()])
}
