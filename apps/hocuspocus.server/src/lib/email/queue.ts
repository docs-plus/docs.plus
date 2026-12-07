/**
 * Email BullMQ producer queue, queue health helpers, and pure job-id helpers.
 * Worker processing lives in worker-only `./worker.ts`; DLQ ops live in `./dlq.ts`.
 *
 * Imports ZERO BullMQ `Worker`, ZERO Prisma, and opens Redis lazily on first queue use
 * so pure unit tests and `rest-api` routes stay strictly isolated from worker runtime.
 */

import { createHash, randomUUID } from 'node:crypto'

import { Queue } from 'bullmq'

import { config } from '../../config/env'
import type {
  DocumentInviteEmailRequest,
  EmailDLQData,
  EmailGatewayHealth,
  EmailJobData,
  EmailResult,
  GenericEmailRequest,
  QueuedEmail
} from '../../types/email.types'
import { toBullMQConnection } from '../../types/redis.types'
import { captureUnknown } from '../instrument'
import { emailLogger } from '../logger'
import { bullmqConnectionOptions, createRedisConnection } from '../redis'
import { emailQueueIds, sendEmailInline, updateSupabaseEmailStatuses } from './delivery'
import { closeEmailProvider } from './providers'

// ---------------------------------------------------------------------------
// Job & key identity (pure)
// ---------------------------------------------------------------------------

export const EMAIL_QUEUE_NAME = 'email-notifications'
export const EMAIL_DLQ_NAME = 'email-notifications-dlq'

// 30 + 60 + 120 + 240 + 480 s: about 15 min of retries, so a short provider
// outage heals on its own. Only a transient failure uses the ladder.
export const EMAIL_JOB_ATTEMPTS = 6

/**
 * Deterministic id for payloads with no single business id (digests, new-doc alerts),
 * so redeliveries collapse to one job. '-' joins the prefix: BullMQ reserves ':'.
 */
export function deterministicJobId(prefix: string, ...fields: (string | undefined)[]): string {
  const digest = createHash('sha256').update(fields.join('|')).digest('hex').slice(0, 32)
  return `${prefix}-${digest}`
}

/** The EmailSentLog key. Its format must not change: old rows still dedupe a retry. */
export const sentLogKey = (jobId: string): string => `email:${jobId}`

/** Namespaced by host, so staging and prod never share a provider key. */
export const providerIdempotencyKey = (namespace: string, id: string): string =>
  `${namespace}/email/${id}`

// ---------------------------------------------------------------------------
// Lazy BullMQ producer queues
// ---------------------------------------------------------------------------

// Opened on first use so importing this module (e.g. from REST or tests) opens no Redis socket.
let emailQueueConnection: ReturnType<typeof toBullMQConnection> | undefined
let emailQueue: Queue<EmailJobData> | null = null
let emailDeadLetterQueue: Queue<EmailDLQData> | null = null

function getQueueConnection() {
  if (emailQueueConnection !== undefined) return emailQueueConnection
  emailQueueConnection = toBullMQConnection(createRedisConnection(bullmqConnectionOptions))
  if (!emailQueueConnection) {
    emailLogger.warn('Redis not configured - email queue will not be available')
  }
  return emailQueueConnection
}

export function getEmailQueue(): Queue<EmailJobData> | null {
  if (emailQueue) return emailQueue
  const connection = getQueueConnection()
  if (!connection) return null
  emailQueue = new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: EMAIL_JOB_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: 30_000
      },
      removeOnComplete: {
        count: 500,
        age: 24 * 3600
      },
      // EmailDeadLetterQueue holds the payload and failure reason from the final
      // attempt, so the failed set stays bounded at 200 / 7 days.
      removeOnFail: {
        count: 200,
        age: 7 * 24 * 3600
      }
    }
  })
  emailQueue.on('error', (err: Error) => {
    emailLogger.error({ err }, 'Email queue error')
    captureUnknown(err)
  })
  return emailQueue
}

export function getEmailDeadLetterQueue(): Queue<EmailDLQData> | null {
  if (emailDeadLetterQueue) return emailDeadLetterQueue
  const connection = getQueueConnection()
  if (!connection) return null
  emailDeadLetterQueue = new Queue<EmailDLQData>(EMAIL_DLQ_NAME, {
    connection,
    defaultJobOptions: {
      removeOnComplete: {
        count: 200,
        age: 30 * 24 * 3600
      }
    }
  })
  return emailDeadLetterQueue
}

/**
 * A stable `jobId` (a pgmq business id) makes a redelivery re-add the same job
 * instead of a duplicate. Without one, a UUID: BullMQ counter ids restart after
 * a Redis reset, and the sent log would skip a new mail as already sent.
 */
export async function queueEmail(data: EmailJobData, jobId?: string): Promise<QueuedEmail> {
  const queue = getEmailQueue()
  if (!queue) {
    emailLogger.warn('Email queue not available - sending synchronously')
    const result = await sendEmailInline(data)
    await updateSupabaseEmailStatuses(emailQueueIds(data), {
      status: result.success ? 'sent' : result.skipped ? 'skipped' : 'failed',
      sent_at: result.success ? new Date().toISOString() : undefined,
      error_message: result.error
    })
    return { inline: result }
  }

  const id = jobId ?? randomUUID()
  await queue.add('send-email', data, {
    priority: data.type === 'notification' || data.type === 'document-invite' ? 1 : 2,
    jobId: id
  })

  emailLogger.debug({ jobId: id, type: data.type }, 'Email queued')

  return { jobId: id }
}

/** Enqueues (or sends inline when Redis is absent) a generic email. */
export async function sendGenericEmail(request: GenericEmailRequest): Promise<EmailResult> {
  const queued = await queueEmail({
    type: 'generic',
    payload: request,
    created_at: new Date().toISOString()
  })
  return 'jobId' in queued ? { success: true, message_id: queued.jobId } : queued.inline
}

/** Enqueues a transactional document invitation email (zero raw tokens in job data). */
export async function queueDocumentInviteEmail(
  request: DocumentInviteEmailRequest,
  jobId?: string
): Promise<QueuedEmail> {
  return queueEmail(
    {
      type: 'document-invite',
      payload: request,
      created_at: new Date().toISOString()
    },
    jobId
  )
}

/** Queue & provider health (replaces deleted `emailGateway.getHealth`). */
export async function getEmailGatewayHealth(): Promise<
  EmailGatewayHealth & { provider: string | null }
> {
  const queueHealth = await getEmailQueueHealth()
  const delivery = config.email.delivery

  return {
    provider: delivery.status === 'ready' ? delivery.provider.name : null,
    queue_connected: queueHealth.available,
    pending_jobs: queueHealth.waiting + queueHealth.delayed,
    failed_jobs: queueHealth.failed
  }
}

export async function getEmailQueueHealth() {
  const queue = getEmailQueue()
  if (!queue) {
    return {
      available: false,
      waiting: 0,
      failed: 0,
      delayed: 0
    }
  }

  const [waiting, failed, delayed] = await Promise.all([
    queue.getWaitingCount(),
    queue.getFailedCount(),
    queue.getDelayedCount()
  ])

  return { available: true, waiting, failed, delayed }
}

export async function closeEmailQueue(): Promise<void> {
  if (emailQueue) {
    await emailQueue.close()
    emailQueue = null
  }
  if (emailDeadLetterQueue) {
    await emailDeadLetterQueue.close()
    emailDeadLetterQueue = null
  }
  emailQueueConnection = undefined
  await closeEmailProvider()
  emailLogger.info('Email queue closed')
}
