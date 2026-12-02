/**
 * Email BullMQ queue, worker, failure classification, send-time privacy/opt-out gate,
 * and health helpers. DLQ inspection/replay/discard/drain live in `./dlq`.
 *
 * Imports ZERO top-level Prisma values and opens Redis lazily on first queue use
 * so pure unit tests and REST routes never initialize database pools or Redis sockets at import.
 */

import { randomUUID } from 'node:crypto'

import { Job, Queue, UnrecoverableError, Worker } from 'bullmq'

import type { EmailConfig } from '../../config/email'
import { config } from '../../config/env'
import type {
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
import { maskEmailsIn } from '../maskEmail'
import { recordJobOutcome } from '../metrics'
import { openableSlug, type PadLinkRow, readPadLinkRows } from '../padLink'
import {
  bullmqConnectionOptions,
  bullmqWorkerConnectionOptions,
  createRedisConnection
} from '../redis'
import { getServiceRoleClient } from '../supabase'
import {
  buildEmailMessage,
  deliverEmail,
  readyEmailDelivery,
  recordEmailBounce,
  sendEmailInline,
  updateSupabaseEmailStatuses
} from './delivery'
import { closeEmailProvider, getEmailProvider } from './providers'
import { EMAIL_CHECK_TIMEOUT_MS, type EmailErrorKind, EmailSendError } from './providers/types'

// ---------------------------------------------------------------------------
// Job & key identity (pure)
// ---------------------------------------------------------------------------

export const EMAIL_QUEUE_NAME = 'email-notifications'
export const EMAIL_DLQ_NAME = 'email-notifications-dlq'

/** The EmailSentLog key. Its format must not change: old rows still dedupe a retry. */
export const sentLogKey = (jobId: string): string => `email:${jobId}`

/** Namespaced by host, so staging and prod never share a provider key. */
export const providerIdempotencyKey = (namespace: string, id: string): string =>
  `${namespace}/email/${id}`

// ---------------------------------------------------------------------------
// Failure classification & DLQ disposition (pure)
// ---------------------------------------------------------------------------

export type EmailFailureAction = 'retry' | 'dead-letter'

/** A template or Prisma error is not the provider's verdict, so time may fix it. */
export const emailFailureKind = (err: unknown): EmailErrorKind =>
  err instanceof EmailSendError ? err.kind : 'transient'

/** `attemptsMade` counts prior attempts inside the processor, so the last one is `+ 1 >= attempts`. */
export function decideEmailFailure(
  err: unknown,
  attemptsMade: number,
  attempts: number
): EmailFailureAction {
  if (emailFailureKind(err) !== 'transient') return 'dead-letter'
  return attemptsMade + 1 >= attempts ? 'dead-letter' : 'retry'
}

const STALLED_ERROR_RE = /stalled/i

/** Whether BullMQ moved the job straight to failed after exhausting `maxStalledCount`. */
export const isStalledEmailError = (err: Error): boolean => STALLED_ERROR_RE.test(err.message)

/**
 * Whether a BullMQ `worker.on('failed')` event is terminal (will not retry).
 * Stalled-out jobs fail with `attemptsMade < attempts` and a plain `Error`, so
 * checking `isStalledEmailError` ahead of `attemptsMade >= attempts` is required
 * for stalled jobs to count as `failed` and settle into the DLQ.
 */
export function isTerminalEmailFailure(
  err: Error,
  attemptsMade: number | undefined,
  attempts: number
): boolean {
  if (attemptsMade === undefined) return true
  return (
    isStalledEmailError(err) ||
    err instanceof UnrecoverableError ||
    err.name === 'UnrecoverableError' ||
    attemptsMade >= attempts
  )
}

// ---------------------------------------------------------------------------
// Send-time privacy & opt-out gate (pure)
// ---------------------------------------------------------------------------

export interface SendTimeRecipient {
  deleted_at: string | null
  notification_preferences: Record<string, unknown> | null
}

export interface SendTimeGateDeps {
  readRecipient: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
}

export type SendTimeGateOutcome =
  | { action: 'send'; data: EmailJobData; skippedQueueIds?: string[] }
  | { action: 'skip'; reason: string }

function isRecipientEmailEnabled(recipient: SendTimeRecipient | null): string | null {
  if (!recipient || recipient.deleted_at !== null) return 'Recipient erased or missing'
  const enabled = recipient.notification_preferences?.email_enabled
  if (enabled !== true && enabled !== 'true') return 'Email disabled by user'
  return null
}

/**
 * Re-checks document access and recipient opt-out at send time.
 * Lookup errors throw so BullMQ retries on transient database outages.
 */
export async function applySendTimeGate(
  data: EmailJobData,
  deps: SendTimeGateDeps
): Promise<SendTimeGateOutcome> {
  if (data.type === 'generic') {
    return { action: 'send', data }
  }

  if (data.type === 'notification') {
    const { payload } = data
    if (payload.recipient_id) {
      const skipReason = isRecipientEmailEnabled(await deps.readRecipient(payload.recipient_id))
      if (skipReason) return { action: 'skip', reason: skipReason }
    }
    if (payload.document_id) {
      const rows = await deps.readPadRows([payload.document_id])
      if (!openableSlug(rows[0] ?? null, payload.recipient_id)) {
        return { action: 'skip', reason: 'Document not openable by the reader' }
      }
    }
    return { action: 'send', data }
  }

  const { payload } = data
  if (payload.recipient_id) {
    const skipReason = isRecipientEmailEnabled(await deps.readRecipient(payload.recipient_id))
    if (skipReason) return { action: 'skip', reason: skipReason }
  }

  const docIds = [...new Set(payload.documents.map((doc) => doc.workspace_id).filter(Boolean))]
  if (docIds.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }

  const rows = await deps.readPadRows(docIds)
  const openableIds = new Set(
    rows
      .filter((row) => openableSlug(row, payload.recipient_id) !== null)
      .map((row) => row.documentId)
  )
  const allowedDocuments = payload.documents.filter((doc) => openableIds.has(doc.workspace_id))
  if (allowedDocuments.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }
  if (allowedDocuments.length < payload.documents.length) {
    const byDoc = payload.queue_ids_by_doc
    if (byDoc) {
      const keptSet = new Set(allowedDocuments.flatMap((doc) => byDoc[doc.workspace_id] ?? []))
      const allMapped = Object.values(byDoc).flat()
      const allKnown = payload.queue_ids ? [...payload.queue_ids, ...allMapped] : allMapped
      const droppedIds = [...new Set(allKnown.filter((id) => !keptSet.has(id)))]
      const keptByDoc = Object.fromEntries(
        allowedDocuments
          .filter((doc) => Object.hasOwn(byDoc, doc.workspace_id))
          .map((doc) => [doc.workspace_id, byDoc[doc.workspace_id]!])
      )
      return {
        action: 'send',
        data: {
          ...data,
          payload: {
            ...payload,
            documents: allowedDocuments,
            queue_ids: [...keptSet],
            queue_ids_by_doc: keptByDoc
          }
        },
        ...(droppedIds.length > 0 ? { skippedQueueIds: droppedIds } : {})
      }
    }
    return {
      action: 'send',
      data: { ...data, payload: { ...payload, documents: allowedDocuments } }
    }
  }
  return { action: 'send', data }
}

/** Auto-suppresses only synchronous SMTP 5.1.x rejects; Resend reports bounces via webhook. */
export function shouldRecordSmtpBounce(err: unknown, delivery: EmailConfig): boolean {
  return (
    err instanceof EmailSendError &&
    err.kind === 'permanent' &&
    delivery.status === 'ready' &&
    delivery.provider.name === 'smtp'
  )
}

// ---------------------------------------------------------------------------
// Lazy BullMQ queues & worker
// ---------------------------------------------------------------------------

// 30 + 60 + 120 + 240 + 480 s: about 15 min of retries, so a short provider
// outage heals on its own. Only a transient failure uses the ladder.
const EMAIL_JOB_ATTEMPTS = 6

// Opened on first use so importing this module (e.g. from REST or tests) opens no Redis socket.
let emailQueueConnection: ReturnType<typeof toBullMQConnection> | undefined
let emailQueue: Queue<EmailJobData> | null = null
let emailDeadLetterQueue: Queue<EmailDLQData> | null = null
const pendingDlqMoves = new Set<Promise<void>>()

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

async function readRecipientForSendGate(userId: string): Promise<SendTimeRecipient | null> {
  const supabase = getServiceRoleClient()
  if (!supabase) throw new Error('Supabase service-role client is not configured')
  const { data, error } = await supabase
    .from('users')
    .select('deleted_at, notification_preferences')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(`Recipient lookup failed: ${error.message}`)
  if (!data) return null
  return {
    deleted_at: data.deleted_at ?? null,
    notification_preferences:
      (data.notification_preferences as Record<string, unknown> | null) ?? null
  }
}

/** The email_queue rows a job settles: one for a notification, several for a digest. */
const queueIdsOf = (data: EmailJobData): string[] => {
  if (data.type === 'notification') return [data.payload.queue_id]
  if (data.type === 'digest') return data.payload.queue_ids ?? []
  return []
}

const settleQueueRows = (
  data: EmailJobData,
  status: 'sent' | 'failed' | 'skipped',
  error?: string,
  options?: { throwOnError?: boolean }
) =>
  updateSupabaseEmailStatuses(
    queueIdsOf(data),
    {
      status,
      sent_at: status === 'sent' ? new Date().toISOString() : undefined,
      error_message: error
    },
    options
  )

async function moveJobToDlq(
  job: Job<EmailJobData>,
  dlqData: EmailDLQData,
  settleReason: string
): Promise<void> {
  await Promise.allSettled([
    settleQueueRows(job.data, 'failed', settleReason),
    getEmailDeadLetterQueue()
      ?.add('failed-email', dlqData)
      .catch((dlqErr: unknown) => {
        emailLogger.error({ err: dlqErr, jobId: job.id }, 'Failed to add email to DLQ')
      })
  ])
}

/** Logs the resolved email configuration state (called on worker boot & invalid repeat). */
export function logEmailConfig(): void {
  const delivery = config.email.delivery
  if (delivery.status === 'ready') {
    emailLogger.info({ provider: delivery.provider.name }, 'email config ready')
  } else if (delivery.status === 'off') {
    emailLogger.info('email config off')
  } else {
    emailLogger.error({ problems: delivery.problems }, 'email config invalid')
  }
}

// Logged as `{ err }` so a bad credential still pages at boot through
// incident-email-broken (err_code EAUTH), and a transient 454 still does not.
export async function checkEmailProviderConnection(): Promise<void> {
  const provider = getEmailProvider()
  if (!provider) return
  const check = await provider.checkConnection({
    signal: AbortSignal.timeout(EMAIL_CHECK_TIMEOUT_MS)
  })
  if (check.ok) {
    emailLogger.info({ provider: provider.name, note: check.note }, 'Email connection check passed')
    return
  }
  emailLogger.error({ err: check.error, provider: provider.name }, 'Email connection check failed')
}

export function createEmailWorker() {
  // `invalid` holds mail: no worker drains the queue until the config is fixed.
  if (config.email.delivery.status === 'invalid') {
    emailLogger.warn('Email worker not created - email config is invalid')
    return null
  }

  // Worker needs dedicated connection (uses blocking commands)
  const workerRedis = createRedisConnection(bullmqWorkerConnectionOptions)
  const workerConnection = toBullMQConnection(workerRedis)

  if (!workerConnection) {
    emailLogger.warn('Cannot create email worker - Redis not configured')
    return null
  }

  // Jobs whose processor catch already settled + moved them to DLQ so `worker.on('failed')`
  // only dead-letters terminal jobs that bypassed the processor catch (e.g. stalled jobs).
  const settledToDlq = new WeakSet<Job<EmailJobData>>()

  const worker = new Worker<EmailJobData>(
    EMAIL_QUEUE_NAME,
    async (job: Job<EmailJobData>): Promise<EmailResult> => {
      const { data } = job
      const startTime = Date.now()
      const jobId = String(job.id)
      const logKey = sentLogKey(jobId)

      emailLogger.info({ jobId: job.id, type: data.type }, 'Processing email job')

      try {
        const { prisma } = await import('../prisma')
        const existingSend = await prisma.emailSentLog.findUnique({
          where: { idempotencyKey: logKey }
        })

        if (existingSend) {
          emailLogger.info(
            { jobId: job.id, originalMessageId: existingSend.messageId },
            'Email already sent (idempotent skip)'
          )
          // The first run can die between the send and the settle. Throw on settle
          // failure so BullMQ retries without resending (deduped via EmailSentLog).
          await settleQueueRows(data, 'sent', undefined, { throwOnError: true })
          return {
            success: true,
            message_id: existingSend.messageId || undefined,
            deduplicated: true
          }
        }

        // `off` is a decision, not a failure: no retry, no dead letter.
        if (config.email.delivery.status === 'off') {
          await settleQueueRows(data, 'skipped', 'email not configured', { throwOnError: true })
          emailLogger.info({ jobId: job.id, type: data.type }, 'Email job skipped: not configured')
          return { success: false, skipped: true, error: 'email not configured' }
        }

        const gate = await applySendTimeGate(data, {
          readRecipient: readRecipientForSendGate,
          readPadRows: (documentIds) => readPadLinkRows(prisma, documentIds)
        })
        if (gate.action === 'skip') {
          await settleQueueRows(data, 'skipped', gate.reason, { throwOnError: true })
          emailLogger.info(
            { jobId: job.id, type: data.type, reason: gate.reason },
            'Email job skipped by send-time gate'
          )
          return { success: false, skipped: true, error: gate.reason }
        }

        const { keyNamespace } = readyEmailDelivery()
        const sent = await deliverEmail(buildEmailMessage(gate.data), {
          jobId,
          idempotencyKey: providerIdempotencyKey(keyNamespace, jobId)
        })

        // Recorded before the settle, so a retry after a crash or settle error dedupes.
        const recipient = Array.isArray(data.payload.to)
          ? data.payload.to[0] || 'unknown'
          : data.payload.to
        await prisma.emailSentLog
          .create({
            data: {
              idempotencyKey: logKey,
              messageId: sent.messageId,
              recipient: String(recipient),
              emailType: data.type
            }
          })
          .catch((logErr: unknown) => {
            // Log but don't fail - email was sent successfully
            emailLogger.warn(
              { err: logErr, jobId: job.id },
              'Failed to record email send in idempotency log'
            )
          })

        // Throw on settle failure so BullMQ retries cleanly via EmailSentLog without resending.
        await settleQueueRows(gate.data, 'sent', undefined, { throwOnError: true })
        if (gate.skippedQueueIds?.length) {
          await updateSupabaseEmailStatuses(
            gate.skippedQueueIds,
            { status: 'skipped', error_message: 'Document not openable by the reader' },
            { throwOnError: true }
          )
        }

        emailLogger.info(
          {
            jobId: job.id,
            durationMs: Date.now() - startTime,
            messageId: sent.messageId,
            queueIds: queueIdsOf(gate.data)
          },
          'Email job completed'
        )
        return { success: true, message_id: sent.messageId }
      } catch (err) {
        const attempts = job.opts.attempts ?? EMAIL_JOB_ATTEMPTS
        const action = decideEmailFailure(err, job.attemptsMade, attempts)
        const failureKind = emailFailureKind(err)
        // A Prisma or template error can quote an address too.
        const message = maskEmailsIn(err instanceof Error ? err.message : String(err))
        // deliverEmail already logged a provider error with `err`. A second
        // `err` line here would count one failure twice in the err_kind alerts.
        if (err instanceof EmailSendError) {
          emailLogger.warn({ jobId: job.id, failureKind, action }, 'Email job failed')
        } else {
          emailLogger.error({ err, jobId: job.id, action }, 'Email job failed')
        }
        // Keep Supabase rows in 'processing' across transient retries.
        if (action === 'retry') throw err

        if (shouldRecordSmtpBounce(err, config.email.delivery)) {
          const recipients = Array.isArray(data.payload.to) ? data.payload.to : [data.payload.to]
          await Promise.all(
            recipients.filter(Boolean).map((recipient) =>
              recordEmailBounce({
                email: recipient,
                bounce_type: 'hard',
                provider: 'smtp',
                reason: message
              }).catch((bounceErr: unknown) => {
                emailLogger.warn(
                  { err: bounceErr, jobId: job.id },
                  'Failed to record permanent SMTP bounce'
                )
              })
            )
          )
        }

        emailLogger.error({ jobId: job.id, failureKind }, 'Email moved to DLQ')
        captureUnknown(err)

        const dlqData: EmailDLQData = {
          ...data,
          originalJobId: job.id ?? undefined,
          failureReason: message,
          failureKind,
          failureCode: err instanceof EmailSendError ? err.code : undefined,
          failedAt: new Date().toISOString()
        }
        await moveJobToDlq(
          job,
          dlqData,
          `${failureKind} failure on attempt ${job.attemptsMade + 1}: ${message}`
        )

        settledToDlq.add(job)
        // The DLQ owns the mail now, so BullMQ must not retry it.
        throw new UnrecoverableError(message)
      }
    },
    {
      connection: workerConnection,
      concurrency: config.email.gateway.workerConcurrency,
      limiter: {
        max: config.email.gateway.rateLimitMax,
        duration: config.email.gateway.rateLimitDuration
      },
      lockDuration: 60000, // email sending is typically fast
      lockRenewTime: 15000,
      stalledInterval: 30000,
      maxStalledCount: 2 // 1 min total before marking stalled
    }
  )

  worker.on('completed', (job) => {
    recordJobOutcome(worker.name, 'completed', job)
    emailLogger.debug({ jobId: job.id }, 'Email job completed')
  })

  // A job that stalls past maxStalledCount fails here and never reaches the
  // processor catch. No `err` key, so each err_kind count stays one line.
  worker.on('failed', (job, err) => {
    const attempts = job?.opts.attempts ?? EMAIL_JOB_ATTEMPTS
    const isStalled = isStalledEmailError(err)
    const terminal = !job || isTerminalEmailFailure(err, job.attemptsMade, attempts)
    recordJobOutcome(worker.name, terminal ? 'failed' : 'retried')
    const failedReason = maskEmailsIn(err.message)
    emailLogger.warn(
      { jobId: job?.id, attempts: job?.attemptsMade, terminal, failedReason },
      'Email job attempt failed'
    )

    // Settle terminal jobs that bypassed the processor catch (e.g. stalled out).
    if (terminal && job && !settledToDlq.has(job)) {
      settledToDlq.add(job)
      const dlqData: EmailDLQData = {
        ...job.data,
        originalJobId: job.id ?? undefined,
        failureReason: failedReason,
        failureKind: 'transient',
        failureCode: isStalled ? 'stalled' : undefined,
        failedAt: new Date().toISOString()
      }
      const task = moveJobToDlq(
        job,
        dlqData,
        `transient failure (${isStalled ? 'stalled' : 'terminal'}): ${failedReason}`
      ).finally(() => {
        pendingDlqMoves.delete(task)
      })
      pendingDlqMoves.add(task)
    }
  })

  worker.on('error', (err) => {
    emailLogger.error({ err }, 'Email worker error')
    captureUnknown(err)
  })

  emailLogger.info('Email worker started')

  return worker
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
    await settleQueueRows(
      data,
      result.success ? 'sent' : result.skipped ? 'skipped' : 'failed',
      result.error
    )
    return { inline: result }
  }

  const id = jobId ?? randomUUID()
  await queue.add('send-email', data, {
    priority: data.type === 'notification' ? 1 : 2,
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
  if (pendingDlqMoves.size > 0) {
    await Promise.allSettled([...pendingDlqMoves])
  }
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
