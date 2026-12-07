/**
 * Worker-only email BullMQ processor, send-time privacy/opt-out gate,
 * failure classification, DLQ handoff, and provider startup checks.
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { type Job, UnrecoverableError, Worker } from 'bullmq'

import type { EmailConfig } from '../../config/email'
import { config } from '../../config/env'
import type { PrismaClient } from '../../generated/prisma/client'
import type { EmailDLQData, EmailJobData, EmailResult } from '../../types/email.types'
import { toBullMQConnection } from '../../types/redis.types'
import { activeGrantRole } from '../documentAccess'
import { captureUnknown } from '../instrument'
import { emailLogger } from '../logger'
import { maskEmailsIn } from '../maskEmail'
import { recordJobOutcome } from '../metrics'
import { openableSlug, type PadLinkRow, readPadLinkRows } from '../padLink'
import { bullmqWorkerConnectionOptions, createRedisConnection } from '../redis'
import { getServiceRoleClient } from '../supabase'
import {
  buildEmailMessage,
  deliverEmail,
  emailJobRecipients,
  emailQueueIds,
  readyEmailDelivery,
  recordEmailBounce,
  updateSupabaseEmailStatuses
} from './delivery'
import { getEmailProvider } from './providers'
import {
  EMAIL_CHECK_TIMEOUT_MS,
  type EmailErrorKind,
  type EmailMessage,
  EmailSendError
} from './providers/types'
import {
  EMAIL_JOB_ATTEMPTS,
  EMAIL_QUEUE_NAME,
  getEmailDeadLetterQueue,
  providerIdempotencyKey,
  sentLogKey
} from './queue'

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
// Send-time privacy & opt-out gate (pure)
// ---------------------------------------------------------------------------

export interface SendTimeRecipient {
  deleted_at: string | null
  notification_preferences: Record<string, unknown> | null
}

export interface SendTimeEmailInvite {
  documentId: string
  acceptedAt: Date | null
  revokedAt: Date | null
  expiresAt: Date
}

export interface SendTimeGateDeps {
  readRecipient: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  readEmailInvite?: (inviteId: string) => Promise<SendTimeEmailInvite | null>
  now?: () => Date
}

export type SendTimeGateOutcome =
  | { action: 'send'; data: EmailJobData; skippedQueueIds?: string[] }
  | { action: 'skip'; reason: string }

const DOC_NOT_OPENABLE_REASON = 'Document not openable by the reader'

function isRecipientEmailEnabled(recipient: SendTimeRecipient | null): string | null {
  if (!recipient || recipient.deleted_at !== null) return 'Recipient erased or missing'
  const enabled = recipient.notification_preferences?.email_enabled
  if (enabled !== true && enabled !== 'true') return 'Email disabled by user'
  return null
}

function openableDocIds(rows: readonly PadLinkRow[], recipientId: string): Set<string> {
  return new Set(
    rows.filter((row) => openableSlug(row, recipientId) !== null).map((row) => row.documentId)
  )
}

function partitionDigestQueueIds(
  allowedDocIds: ReadonlySet<string>,
  byDoc: Record<string, string[]>,
  allQueueIds?: readonly string[]
): { keptIds: string[]; droppedIds: string[]; keptByDoc: Record<string, string[]> } {
  const keptEntries = Object.entries(byDoc).filter(([docId]) => allowedDocIds.has(docId))
  const keptSet = new Set(keptEntries.flatMap(([, ids]) => ids))
  const allMapped = Object.values(byDoc).flat()
  const allKnown = allQueueIds ? [...allQueueIds, ...allMapped] : allMapped
  const droppedIds = [...new Set(allKnown.filter((id) => !keptSet.has(id)))]
  return {
    keptIds: [...keptSet],
    droppedIds,
    keptByDoc: Object.fromEntries(keptEntries)
  }
}

/**
 * Re-checks document access and recipient opt-out concurrently at send time.
 * Lookup errors throw so BullMQ retries on transient database outages.
 */
export async function applySendTimeGate(
  data: EmailJobData,
  deps: SendTimeGateDeps
): Promise<SendTimeGateOutcome> {
  if (data.type === 'generic') {
    return { action: 'send', data }
  }

  if (data.type === 'document-invite') {
    const now = (deps.now ?? (() => new Date()))()
    const { documentId, inviteId, isDirectGrant, recipientUserId } = data.payload
    const [rows, invite, recipient] = await Promise.all([
      documentId ? deps.readPadRows([documentId]) : Promise.resolve<PadLinkRow[]>([]),
      inviteId && deps.readEmailInvite
        ? deps.readEmailInvite(inviteId)
        : Promise.resolve<SendTimeEmailInvite | null | undefined>(undefined),
      isDirectGrant && recipientUserId
        ? deps.readRecipient(recipientUserId)
        : Promise.resolve<SendTimeRecipient | null | undefined>(undefined)
    ])

    const doc = rows.find((row) => row.documentId === documentId)
    if (!doc || doc.deletedAt !== null) {
      return { action: 'skip', reason: 'Document missing or trashed' }
    }

    // Direct-grant emails are transactional share notices (not gated on chat email_enabled),
    // but must still confirm the recipient is not erased and still owns or holds an active grant.
    if (isDirectGrant && recipientUserId) {
      if (!recipient || recipient.deleted_at !== null) {
        return { action: 'skip', reason: 'Recipient erased or missing' }
      }
      const isOwner = doc.ownerId === recipientUserId
      const hasActiveGrant = Boolean(
        doc.grants?.some(
          (grant) =>
            grant.userId === recipientUserId &&
            activeGrantRole(
              {
                role: grant.role ?? 'view',
                revokedAt: grant.revokedAt,
                expiresAt: grant.expiresAt
              },
              now
            ) !== null
        )
      )
      if (!isOwner && !hasActiveGrant) {
        return { action: 'skip', reason: 'Recipient access revoked' }
      }
    }

    if (inviteId) {
      if (!deps.readEmailInvite) {
        throw new Error('Email invite send-time lookup is not configured')
      }
      if (!invite || invite.documentId !== documentId) {
        return { action: 'skip', reason: 'Invitation not found' }
      }
      if (invite.revokedAt !== null) {
        return { action: 'skip', reason: 'Invitation cancelled' }
      }
      if (invite.acceptedAt !== null) {
        return { action: 'skip', reason: 'Invitation already accepted' }
      }
      if (invite.expiresAt.getTime() <= now.getTime()) {
        return { action: 'skip', reason: 'Invitation expired' }
      }
    }

    return { action: 'send', data }
  }

  const recipientId = data.payload.recipient_id
  const docIds =
    data.type === 'notification'
      ? data.payload.document_id
        ? [data.payload.document_id]
        : []
      : [...new Set(data.payload.documents.map((doc) => doc.workspace_id).filter(Boolean))]

  const [recipient, rows] = await Promise.all([
    recipientId ? deps.readRecipient(recipientId) : Promise.resolve(undefined),
    docIds.length > 0 ? deps.readPadRows(docIds) : Promise.resolve<PadLinkRow[]>([])
  ])

  if (recipient !== undefined) {
    const skipReason = isRecipientEmailEnabled(recipient)
    if (skipReason) return { action: 'skip', reason: skipReason }
  }

  if (data.type === 'notification') {
    if (docIds.length > 0 && !openableSlug(rows[0] ?? null, recipientId)) {
      return { action: 'skip', reason: DOC_NOT_OPENABLE_REASON }
    }
    return { action: 'send', data }
  }

  if (docIds.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }

  const { payload } = data
  const openable = openableDocIds(rows, recipientId)
  const allowedDocuments = payload.documents.filter((doc) => openable.has(doc.workspace_id))
  if (allowedDocuments.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }
  if (allowedDocuments.length < payload.documents.length) {
    const byDoc = payload.queue_ids_by_doc
    if (byDoc) {
      const allowedDocIds = new Set(allowedDocuments.map((doc) => doc.workspace_id))
      const { keptIds, droppedIds, keptByDoc } = partitionDigestQueueIds(
        allowedDocIds,
        byDoc,
        payload.queue_ids
      )
      return {
        action: 'send',
        data: {
          ...data,
          payload: {
            ...payload,
            documents: allowedDocuments,
            queue_ids: keptIds,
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

// ---------------------------------------------------------------------------
// Worker runtime, DLQ handoff & startup config checks
// ---------------------------------------------------------------------------

const pendingDlqMoves = new Set<Promise<void>>()

async function readRecipientForSendGate(
  userId: string,
  supabaseClient?: SupabaseClient | null
): Promise<SendTimeRecipient | null> {
  const supabase = supabaseClient ?? getServiceRoleClient()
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

export async function moveJobToDlq(
  job: Pick<Job<EmailJobData>, 'id' | 'data'>,
  dlqData: EmailDLQData,
  settleReason: string,
  settleStatuses: typeof updateSupabaseEmailStatuses = updateSupabaseEmailStatuses
): Promise<void> {
  await Promise.allSettled([
    settleStatuses(emailQueueIds(job.data), {
      status: 'failed',
      error_message: settleReason
    }),
    getEmailDeadLetterQueue()
      ?.add('failed-email', dlqData)
      .catch((dlqErr: unknown) => {
        emailLogger.error({ err: dlqErr, jobId: job.id }, 'Failed to add email to DLQ')
      })
  ])
}

/** Awaits any in-flight `worker.on('failed')` DLQ moves during worker shutdown. */
export async function drainPendingEmailDlqMoves(): Promise<void> {
  if (pendingDlqMoves.size > 0) {
    await Promise.allSettled([...pendingDlqMoves])
  }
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

export interface EmailWorkerDeps {
  prisma: Pick<PrismaClient, 'emailSentLog' | 'documentMetadata' | 'documentEmailInvite'>
  supabase?: SupabaseClient | null
}

export interface EmailJobInput {
  id: string | undefined
  data: EmailJobData
  attemptsMade: number
  attempts?: number
}

export interface ProcessEmailJobDeps {
  prisma: Pick<PrismaClient, 'emailSentLog' | 'documentMetadata' | 'documentEmailInvite'>
  supabase?: SupabaseClient | null
  delivery?: EmailConfig
  readRecipient?: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows?: (documentIds: string[]) => Promise<PadLinkRow[]>
  readEmailInvite?: (inviteId: string) => Promise<SendTimeEmailInvite | null>
  now?: () => Date
  buildMessage?: (data: EmailJobData) => EmailMessage
  deliver?: typeof deliverEmail
  settleStatuses?: typeof updateSupabaseEmailStatuses
  recordBounce?: typeof recordEmailBounce
  moveToDlq?: (dlqData: EmailDLQData, settleReason: string) => Promise<void>
  onSettledToDlq?: () => void
}

/**
 * Processes one email job end-to-end: `EmailSentLog` dedupe, send-time privacy/opt-out gate,
 * single-render message build + digest fitting, provider delivery, status settling,
 * SMTP permanent bounce recording, and terminal DLQ handoff.
 */
export async function processEmailJob(
  job: EmailJobInput,
  deps: ProcessEmailJobDeps
): Promise<EmailResult> {
  const { data } = job
  const startTime = Date.now()
  const jobId = String(job.id)
  const logKey = sentLogKey(jobId)
  const delivery = deps.delivery ?? config.email.delivery
  const settleStatuses = deps.settleStatuses ?? updateSupabaseEmailStatuses
  const settleQueueRows = (
    target: EmailJobData,
    status: 'sent' | 'failed' | 'skipped',
    error?: string,
    options?: { throwOnError?: boolean }
  ) =>
    settleStatuses(
      emailQueueIds(target),
      {
        status,
        sent_at: status === 'sent' ? new Date().toISOString() : undefined,
        error_message: error
      },
      options
    )

  const readPadRows =
    deps.readPadRows ??
    ((documentIds: string[]) =>
      readPadLinkRows(deps.prisma, documentIds, { includeCardData: false }))
  const settleSentAndSkipped = async (
    sentIds: readonly string[],
    skippedIds?: readonly string[]
  ): Promise<void> => {
    const tasks: Promise<void>[] = []
    if (sentIds.length > 0) {
      tasks.push(
        settleStatuses(
          sentIds,
          { status: 'sent', sent_at: new Date().toISOString() },
          { throwOnError: true }
        )
      )
    }
    if (skippedIds?.length) {
      tasks.push(
        settleStatuses(
          skippedIds,
          { status: 'skipped', error_message: DOC_NOT_OPENABLE_REASON },
          { throwOnError: true }
        )
      )
    }
    if (tasks.length > 0) await Promise.all(tasks)
  }

  emailLogger.info({ jobId: job.id, type: data.type }, 'Processing email job')

  try {
    const existingSend = await deps.prisma.emailSentLog.findUnique({
      where: { idempotencyKey: logKey }
    })

    if (existingSend) {
      emailLogger.info(
        { jobId: job.id, originalMessageId: existingSend.messageId },
        'Email already sent (idempotent skip)'
      )
      // Re-partition digest rows by current pad access before settling so a retry
      // after partial send-time stripping never stamps dropped private/trashed rows 'sent'.
      // Rows already settled 'sent' stay protected by `.neq('status', 'sent')` in delivery.ts.
      if (data.type === 'digest' && data.payload.queue_ids_by_doc) {
        const docIds = [
          ...new Set(data.payload.documents.map((doc) => doc.workspace_id).filter(Boolean))
        ]
        const rows = docIds.length > 0 ? await readPadRows(docIds) : []
        const openable = openableDocIds(rows, data.payload.recipient_id)
        const allowedDocIds = new Set(
          data.payload.documents
            .filter((doc) => openable.has(doc.workspace_id))
            .map((doc) => doc.workspace_id)
        )
        const { keptIds, droppedIds } = partitionDigestQueueIds(
          allowedDocIds,
          data.payload.queue_ids_by_doc,
          data.payload.queue_ids
        )
        await settleSentAndSkipped(keptIds, droppedIds)
      } else {
        await settleQueueRows(data, 'sent', undefined, { throwOnError: true })
      }
      return {
        success: true,
        message_id: existingSend.messageId || undefined,
        deduplicated: true
      }
    }

    // `off` is a decision, not a failure: no retry, no dead letter.
    if (delivery.status === 'off') {
      await settleQueueRows(data, 'skipped', 'email not configured', { throwOnError: true })
      emailLogger.info({ jobId: job.id, type: data.type }, 'Email job skipped: not configured')
      return { success: false, skipped: true, error: 'email not configured' }
    }

    const readRecipient =
      deps.readRecipient ?? ((userId: string) => readRecipientForSendGate(userId, deps.supabase))
    const readEmailInvite =
      deps.readEmailInvite ??
      ((inviteId: string) =>
        deps.prisma.documentEmailInvite.findUnique({
          where: { id: inviteId },
          select: { documentId: true, acceptedAt: true, revokedAt: true, expiresAt: true }
        }))

    const gate = await applySendTimeGate(data, {
      readRecipient,
      readPadRows,
      readEmailInvite,
      now: deps.now
    })
    if (gate.action === 'skip') {
      await settleQueueRows(data, 'skipped', gate.reason, { throwOnError: true })
      emailLogger.info(
        { jobId: job.id, type: data.type, reason: gate.reason },
        'Email job skipped by send-time gate'
      )
      return { success: false, skipped: true, error: gate.reason }
    }

    const ready = delivery.status === 'ready' ? delivery : readyEmailDelivery()
    const message = deps.buildMessage
      ? deps.buildMessage(gate.data)
      : buildEmailMessage(gate.data, { from: ready.from })
    const deliver = deps.deliver ?? deliverEmail
    const sent = await deliver(message, {
      jobId,
      idempotencyKey: providerIdempotencyKey(ready.keyNamespace, jobId)
    })

    // Recorded before the settle, so a retry after a crash or settle error dedupes.
    const recipient = emailJobRecipients(data)[0] || 'unknown'
    await deps.prisma.emailSentLog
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
    await settleSentAndSkipped(emailQueueIds(gate.data), gate.skippedQueueIds)

    emailLogger.info(
      {
        jobId: job.id,
        durationMs: Date.now() - startTime,
        messageId: sent.messageId,
        queueIds: emailQueueIds(gate.data)
      },
      'Email job completed'
    )
    return { success: true, message_id: sent.messageId }
  } catch (err) {
    const attempts = job.attempts ?? EMAIL_JOB_ATTEMPTS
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

    if (shouldRecordSmtpBounce(err, delivery)) {
      const recordBounce = deps.recordBounce ?? recordEmailBounce
      const recipients = emailJobRecipients(data)
      await Promise.all(
        recipients.filter(Boolean).map((recipient) =>
          recordBounce({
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
    const settleReason = `${failureKind} failure on attempt ${job.attemptsMade + 1}: ${message}`
    if (deps.moveToDlq) {
      await deps.moveToDlq(dlqData, settleReason)
    } else {
      await moveJobToDlq({ id: job.id, data }, dlqData, settleReason, settleStatuses)
    }

    deps.onSettledToDlq?.()
    // The DLQ owns the mail now, so BullMQ must not retry it.
    throw new UnrecoverableError(message)
  }
}

export function createEmailWorker(deps: EmailWorkerDeps): Worker<EmailJobData> | null {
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
    (job: Job<EmailJobData>): Promise<EmailResult> =>
      processEmailJob(
        {
          id: job.id,
          data: job.data,
          attemptsMade: job.attemptsMade,
          attempts: job.opts.attempts
        },
        {
          prisma: deps.prisma,
          supabase: deps.supabase,
          onSettledToDlq: () => {
            settledToDlq.add(job)
          }
        }
      ),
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
