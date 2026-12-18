/**
 * Producer-only queue for Version card change summaries.
 * Worker processing lives in worker-only `./changeSummaryWorker.ts`.
 *
 * Imports ZERO BullMQ `Worker`, ZERO Prisma, and opens Redis lazily on first
 * use so importing this module opens zero Redis sockets.
 */

import { config } from '../config/env'
import { createLazyQueue } from './bullmqProducer'
import { queueLogger } from './logger'
import { CHANGE_SUMMARY_QUEUE_NAME } from './metrics/registry'

export interface ChangeSummaryJob {
  documentId: string
  version: number
}

export const CHANGE_SUMMARY_ATTEMPTS = 2

const changeSummaryQueue = createLazyQueue<ChangeSummaryJob>({
  name: CHANGE_SUMMARY_QUEUE_NAME,
  logger: queueLogger,
  defaultJobOptions: {
    attempts: CHANGE_SUMMARY_ATTEMPTS,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 100, age: 3600 },
    removeOnFail: { count: 100, age: 7 * 24 * 3600 }
  },
  // Only open the queue socket when version cards are enabled.
  monitor: () => config.socialCard.kinds.has('version')
})

/**
 * Never throws: a summary that is never written leaves null, and the card falls back.
 * The Version card and the hovercard's version reply read it; each job decodes two snapshots.
 */
export const enqueueChangeSummary = (job: ChangeSummaryJob): void => {
  if (!config.socialCard.kinds.has('version')) return
  const warn = (err: unknown) =>
    queueLogger.warn({ err, ...job }, 'Failed to enqueue the version change summary')
  try {
    changeSummaryQueue
      .get()
      .add('summarize', job, { jobId: `${job.documentId}-v${job.version}` })
      .catch(warn)
  } catch (err) {
    warn(err)
  }
}

export const closeChangeSummaryQueue = (): Promise<void> => changeSummaryQueue.close()
