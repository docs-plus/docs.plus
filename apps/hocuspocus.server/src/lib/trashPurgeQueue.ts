/**
 * Producer-only bulk Trash purge queue (#216). Emptying a large Trash answers
 * 202 immediately from REST and runs asynchronously in `./trashPurgeWorker.ts`.
 *
 * Imports ZERO BullMQ `Worker`, ZERO Prisma, and opens Redis lazily on first
 * use so importing this module from REST or tests opens zero Redis sockets.
 */

import { createLazyQueue } from './bullmqProducer'
import { queueLogger } from './logger'
import { TRASH_PURGE_QUEUE_NAME } from './metrics/registry'

export { TRASH_PURGE_QUEUE_NAME }

export const TRASH_PURGE_ATTEMPTS = 3

export interface TrashPurgeJob {
  ownerId: string
  ids?: string[]
}

// Colon-free by contract: BullMQ reserves ':' as its Redis key separator and
// throws on custom jobIds containing it.
export const trashPurgeEmptyAllJobId = (ownerId: string): string =>
  `trash-purge-${ownerId.replaceAll(':', '_')}`

const trashPurgeQueue = createLazyQueue<TrashPurgeJob>({
  name: TRASH_PURGE_QUEUE_NAME,
  logger: queueLogger,
  defaultJobOptions: {
    attempts: TRASH_PURGE_ATTEMPTS,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 100, age: 3600 },
    removeOnFail: { count: 100, age: 7 * 24 * 3600 }
  }
})

/**
 * Enqueues a bulk Trash purge job. Empty-all (`ids` omitted) uses a per-owner
 * deterministic `jobId` to deduplicate in-flight double-clicks while allowing a
 * fresh run once a prior job has finished.
 */
export const enqueueTrashPurge = async (job: TrashPurgeJob): Promise<void> => {
  if (!job.ownerId) return
  if (job.ids !== undefined && job.ids.length === 0) return

  const q = trashPurgeQueue.get()
  if (job.ids === undefined) {
    const jobId = trashPurgeEmptyAllJobId(job.ownerId)
    const existing = await q.getJob(jobId)
    if (existing && ((await existing.isCompleted()) || (await existing.isFailed()))) {
      // Another concurrent double-click may have already removed or replaced this job.
      await existing.remove().catch(() => {})
    }
    await q.add('purge-trash', { ownerId: job.ownerId }, { jobId })
    return
  }

  await q.add('purge-trash', { ownerId: job.ownerId, ids: job.ids })
}

export const closeTrashPurgeQueue = (): Promise<void> => trashPurgeQueue.close()
