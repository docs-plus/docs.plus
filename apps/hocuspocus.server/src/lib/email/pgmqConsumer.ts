/**
 * Worker-only email pgmq consumer: adaptive digest planning, zero-decode heading
 * resolution, per-batch decode caching, lazy 1-MGET settings, and status settles.
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import type { Logger } from 'pino'

import { config } from '../../config/env'
import type { PrismaClient } from '../../generated/prisma/client'
import { createComputeDocumentChanges } from '../../modules/document-changes/domain/computeDocumentChanges'
import type { ComputeDocumentChanges, ComputeOutcome } from '../../modules/document-changes/types'
import type {
  DigestDocument,
  DigestEmailRequest,
  NotificationEmailRequest
} from '../../types/email.types'
import { chatLink, type ChatSource } from '../chatLink'
import { captureUnknown } from '../instrument'
import { WORKER_LARGE_DECODE_WAIT_MS } from '../largeDecodeGate'
import { emailLogger } from '../logger'
import { maskEmail, maskEmailsIn } from '../maskEmail'
import { type PadLinkRow, readPadLinkRows } from '../padLink'
import {
  cachedInBatch,
  createPgmqConsumer,
  type PgmqConsumer,
  type PgmqConsumerContext,
  type PgmqRpcClient,
  readMessageActiveSingle,
  resolvePadRow
} from '../pgmqConsumer'
import { getOwnerProfiles } from '../profiles'
import { isUuid } from '../uuid'
import { emailQueueIds, updateSupabaseEmailStatuses } from './delivery'
import {
  buildDigestDocuments,
  CONTENT_CHANGE_TYPE,
  decideDigestOutcome,
  digestDocumentId,
  type DigestDocumentMeta,
  type DigestSettingsReader,
  dropContentChanges,
  enrichDigestDocuments,
  isTransientComputeFailure,
  normaliseDigestFrequency,
  normaliseNotificationType,
  planDigestMails,
  readDigestSettings,
  resolveHeadingLabel,
  type TransientComputeFailure,
  visibleDigestDocuments
} from './digest'
import {
  createEmailBatchPrefetcher,
  EMAIL_MAX_AGE_MS,
  type EmailBatchPrefetch,
  type EmailQueuePayload,
  readChannelMeta,
  readDigestLastVisitsSingle
} from './pgmqBatch'
import { deterministicJobId, queueEmail } from './queue'

export type { EmailQueuePayload } from './pgmqBatch'

const POLL_INTERVAL_MS = 2000
const BATCH_SIZE = 50
const VISIBILITY_TIMEOUT = 180 // Seconds before message becomes visible again (covers slow digest compute)
const EMAIL_PGMQ_CONCURRENCY = 2
const EMAIL_PGMQ_MAX_READ_COUNT = 3

export interface EmailPgmqConsumerDeps {
  prisma: Pick<PrismaClient, 'documentMetadata' | 'documents' | '$queryRaw'>
  redis: DigestSettingsReader | null
  getClient?: () => PgmqRpcClient | null
  queueEmail?: typeof queueEmail
  settleStatuses?: typeof updateSupabaseEmailStatuses
  computeChanges?: ComputeDocumentChanges
  appUrl?: string
  supabaseUrl?: string
  retentionDays?: number
  now?: () => number
  logger?: Logger
}

/** Anchor digest `now` and `created_at` to `payload.enqueued_at` so redeliveries preserve dedupe. */
function resolveAnchorDate(enqueuedAt: string | undefined, now: () => number): Date {
  const parsed = enqueuedAt ? Date.parse(enqueuedAt) : Number.NaN
  return Number.isNaN(parsed) ? new Date(now()) : new Date(parsed)
}

/** Creates the worker-only email pgmq consumer with 50-message batch prefetch and lazy 1-MGET digest settings. */
export function createEmailPgmqConsumer(deps: EmailPgmqConsumerDeps): PgmqConsumer {
  const logger = deps.logger ?? emailLogger
  const enqueue = deps.queueEmail ?? queueEmail
  const settleStatuses = deps.settleStatuses ?? updateSupabaseEmailStatuses
  const now = deps.now ?? Date.now
  const resolveAppUrl = () => deps.appUrl ?? config.email.appUrl
  const resolveSupabaseUrl = () => deps.supabaseUrl ?? config.supabase.url
  const resolveRetentionDays = () => deps.retentionDays ?? config.worker.autosaveRetentionDays

  const computeDocumentChanges =
    deps.computeChanges ??
    createComputeDocumentChanges({
      prisma: deps.prisma,
      logger,
      getOwnerProfiles,
      decodeRoute: 'worker-digest-changes',
      decodeWaitMs: WORKER_LARGE_DECODE_WAIT_MS,
      fallbackOnPrunedBaseline: true
    })

  /**
   * Wraps `computeDocumentChanges` with a per-batch `(documentId, since, until, scope)` cache.
   * Transient `'busy'` and `'anchor-missing'` refusals are evicted so sibling recipients retry.
   */
  function createBatchComputeChanges(batchCache: Map<string, unknown>): ComputeDocumentChanges {
    return (request) => {
      const cacheKey = `changes:${request.documentId}|${request.since.toISOString()}|${request.until.toISOString()}|${request.scope}`
      return cachedInBatch<ComputeOutcome>(
        batchCache,
        cacheKey,
        () => computeDocumentChanges(request),
        (outcome) => outcome.ok || !isTransientComputeFailure(outcome.reason)
      )
    }
  }

  /** A row queued before #647 names only its channel, so the document comes from there. */
  async function readChannelSource(
    client: PgmqRpcClient,
    channelId: string,
    ctx: PgmqConsumerContext<EmailBatchPrefetch>
  ): Promise<ChatSource | null> {
    const meta = await readChannelMeta(client, channelId, ctx)
    return { documentId: meta?.workspace_id ?? null, messageId: null }
  }

  /**
   * No single business id exists, so the BullMQ jobId is hashed from the recipient,
   * frequency, resolved mode (`aggregate` vs `docKey`), and the message's whole queue id list.
   * Transient errors leave un-handed-off rows in `processing` until `onPoison` settles them.
   */
  async function processDigestMessage(
    client: PgmqRpcClient,
    msgId: number,
    payload: EmailQueuePayload,
    ctx: PgmqConsumerContext<EmailBatchPrefetch>
  ): Promise<boolean> {
    const recipientEmail = payload.recipient_email
    const recipientId = payload.recipient_id
    const queueIds = emailQueueIds(payload)
    if (!recipientEmail || !recipientId) {
      await settleStatuses(queueIds, {
        status: 'skipped',
        error_message: 'Missing recipient email or id'
      })
      logger.warn({ msgId }, 'Digest skipped; missing recipient email or id')
      return true
    }

    const appUrl = resolveAppUrl()
    const anchorDate = resolveAnchorDate(payload.enqueued_at, now)
    const anchorIso = anchorDate.toISOString()
    const frequency = normaliseDigestFrequency(payload.frequency)

    try {
      const notifications = payload.notifications || []

      // One batched read for the whole batch (falling back per message if the batch slice failed),
      // filtered by the audience rule once so private/trashed docs leave the digest whole.
      let metaById = new Map<string, DigestDocumentMeta>()
      let metaReadFailed = false
      try {
        const ids = [...new Set(notifications.flatMap((n) => digestDocumentId(n) ?? []))]
        const padRows = ctx.batch?.padRows
        const rows: PadLinkRow[] =
          padRows && ids.every((id) => padRows.has(id))
            ? ids.flatMap((id) => {
                const row = padRows.get(id)
                return row ? [row] : []
              })
            : await readPadLinkRows(deps.prisma, ids)
        metaById = visibleDigestDocuments(rows, recipientId)
      } catch (err) {
        logger.error({ err, msgId }, 'Digest metadata read failed')
        metaReadFailed = true
      }

      const supabaseUrl = resolveSupabaseUrl()
      const recipientAvatarUrl =
        resolveUserAvatarUrl(
          {
            id: recipientId,
            avatarUrl: payload.recipient_avatar_url,
            avatarUpdatedAt: payload.recipient_avatar_updated_at
          },
          supabaseUrl
        ) ?? undefined

      // Pure and built before compute, so the enrichment fallback below still carries pad links.
      const {
        documents: built,
        queueIdsByDocument,
        baselineByDocument
      } = buildDigestDocuments(notifications, metaById, appUrl, supabaseUrl)
      let enriched: DigestDocument[] = built
      let deferReason: TransientComputeFailure | null = null
      let failedChangeDocIds: string[] = []
      try {
        const result = await enrichDigestDocuments(built, {
          computeChanges: createBatchComputeChanges(ctx.batchCache),
          readLastVisits: (reader, documentIds) => {
            const prefetched = ctx.batch?.lastVisitsByRecipient?.get(reader)
            if (prefetched) return Promise.resolve(prefetched)
            return readDigestLastVisitsSingle(client, reader, documentIds, logger)
          },
          logger,
          appUrl,
          recipientId,
          frequency,
          now: anchorDate,
          retentionDays: resolveRetentionDays(),
          baselineByDocument,
          allowDefer: ctx.readCt < EMAIL_PGMQ_MAX_READ_COUNT
        })
        enriched = result.documents
        deferReason = result.deferReason
        failedChangeDocIds = result.failedChangeDocIds
      } catch (err) {
        // Never ship an unverified stub content_changes card; keep surviving chats only.
        logger.warn({ err, msgId }, 'Digest content-change enrichment failed')
        failedChangeDocIds = built
          .filter((doc) => doc.content_changes)
          .map((doc) => doc.workspace_id)
        enriched = built.map(dropContentChanges)
      }

      const outcome = decideDigestOutcome({
        documents: enriched,
        metaReadFailed,
        enrichmentDeferred: deferReason !== null
      })

      if (outcome.kind === 'defer') {
        logger.warn(
          {
            msgId,
            reason: metaReadFailed ? 'metadata-read-failed' : deferReason,
            to: maskEmail(recipientEmail)
          },
          'Digest deferred for retry'
        )
        return false
      }

      if (outcome.kind === 'skip') {
        if (failedChangeDocIds.length > 0) {
          logger.warn(
            { msgId, failedChangeDocIds, readCt: ctx.readCt, to: maskEmail(recipientEmail) },
            'Digest has no surviving content after change compute failure'
          )
          return false
        }
        await settleStatuses(queueIds, {
          status: 'skipped',
          error_message: 'No digest content'
        })
        logger.info({ msgId, to: maskEmail(recipientEmail) }, 'Digest email skipped')
        return true
      }

      // Lazy 1-MGET per batch: defer and skip arms never touch Redis.
      const { grouping, maxKb } = await cachedInBatch(ctx.batchCache, 'digest-settings', () =>
        readDigestSettings(deps.redis)
      )
      const plan = planDigestMails(outcome.documents, { grouping, queueIds, queueIdsByDocument })
      const maxBytes = maxKb * 1024
      const queueKey = [...queueIds].sort().join(',')

      for (const { documents, queueIds: mailQueueIds } of plan.mails) {
        const resolvedAggregate = documents.length > 1
        const docKey = documents.map((document) => document.workspace_id).join(',')
        const queueIdsByDoc = queueIdsByDocument
          ? Object.fromEntries(
              documents
                .map(
                  (doc) =>
                    [doc.workspace_id, queueIdsByDocument.get(doc.workspace_id) ?? []] as const
                )
                .filter(([, ids]) => ids.length > 0)
            )
          : undefined
        const digestPayload: DigestEmailRequest = {
          to: recipientEmail,
          recipient_name: payload.recipient_name || 'User',
          recipient_id: recipientId,
          ...(recipientAvatarUrl ? { recipient_avatar_url: recipientAvatarUrl } : {}),
          frequency,
          documents,
          period_end: anchorIso,
          queue_ids: mailQueueIds,
          max_bytes: maxBytes,
          ...(queueIdsByDoc && Object.keys(queueIdsByDoc).length > 0
            ? { queue_ids_by_doc: queueIdsByDoc }
            : {})
        }
        // Key digest jobId on the resolved mode so `'auto'` matches `'document'`/`'aggregate'` consistently.
        const idempotencyJobId = resolvedAggregate
          ? deterministicJobId('digest', recipientId, payload.frequency, queueKey)
          : deterministicJobId('digest', recipientId, payload.frequency, docKey, queueKey)
        // Without Redis the send runs inline and settles its rows; its failure is final.
        await enqueue(
          { type: 'digest', payload: digestPayload, created_at: anchorIso },
          idempotencyJobId
        )
      }

      // A mailed row stays 'processing' until the email worker hears from the provider.
      // Settled after the loop, so a failed enqueue leaves these rows in 'processing' for retry.
      const failedQueueIdSet =
        failedChangeDocIds.length > 0 && queueIdsByDocument
          ? new Set(failedChangeDocIds.flatMap((docId) => queueIdsByDocument.get(docId) ?? []))
          : null
      const failedLeftOver = failedQueueIdSet
        ? plan.leftOver.filter((id) => failedQueueIdSet.has(id))
        : []
      const skippedLeftOver = failedQueueIdSet
        ? plan.leftOver.filter((id) => !failedQueueIdSet.has(id))
        : plan.leftOver
      if (failedLeftOver.length > 0) {
        await settleStatuses(failedLeftOver, {
          status: 'failed',
          error_message: 'Digest change compute failed on final attempt'
        })
      }
      await settleStatuses(skippedLeftOver, {
        status: 'skipped',
        error_message: 'Not in any digest mail'
      })
      logger.info(
        {
          msgId,
          grouping,
          mails: plan.mails.length,
          skipped: skippedLeftOver.length,
          failed: failedLeftOver.length,
          to: maskEmail(recipientEmail),
          notifications: notifications.length
        },
        'Digest email queued from pgmq'
      )
      return true
    } catch (err) {
      logger.error({ err, msgId }, 'Error processing digest queue message')
      // Keep rows in 'processing' on transient pgmq retries; `onPoison` settles 'failed' once exhausted.
      return false
    }
  }

  /** queue_id (the email_queue row id) is the stable BullMQ jobId. */
  async function processNotificationMessage(
    client: PgmqRpcClient,
    msgId: number,
    payload: EmailQueuePayload,
    ctx: PgmqConsumerContext<EmailBatchPrefetch>
  ): Promise<boolean> {
    // A content_change is digest-only: this chat-shaped mail cannot show a change.
    if (payload.notification_type === CONTENT_CHANGE_TYPE) {
      await settleStatuses(emailQueueIds(payload), {
        status: 'skipped',
        error_message: 'content_change is digest-only'
      })
      logger.warn({ msgId }, 'Refused a content_change on the immediate path')
      return true
    }

    const queueId = payload.queue_id
    const to = payload.to
    if (!queueId || !to) {
      await settleStatuses(emailQueueIds(payload), {
        status: 'skipped',
        error_message: 'Missing queue_id or recipient email'
      })
      logger.warn({ msgId }, 'Notification email skipped; missing queue_id or recipient')
      return true
    }

    const checkMessageActive = (messageId: string): Promise<boolean> => {
      if (ctx.batch?.activeMessageIds !== undefined && isUuid(messageId)) {
        return Promise.resolve(ctx.batch.activeMessageIds.has(messageId))
      }
      return readMessageActiveSingle(client, messageId, ctx.batchCache)
    }

    // A failed read is not an answer: leave the row 'processing' so pgmq redelivers.
    let link: Awaited<ReturnType<typeof chatLink.forEmail>>
    let messageActive: boolean
    try {
      ;[link, messageActive] = await Promise.all([
        chatLink.forEmail(
          {
            recipient_id: payload.recipient_id || '',
            channel_id: payload.channel_id,
            workspace_id: payload.workspace_id,
            message_id: payload.message_id
          },
          {
            readSource: () => readChannelSource(client, payload.channel_id || '', ctx),
            readPadRow: (documentId) => resolvePadRow(deps.prisma, documentId, ctx)
          },
          resolveAppUrl()
        ),
        payload.message_id ? checkMessageActive(payload.message_id) : Promise.resolve(true)
      ])
    } catch (err) {
      logger.warn({ err, msgId }, 'Email link or message lookup failed; deferred')
      return false
    }

    if (link.kind === 'leave-out') {
      await settleStatuses(emailQueueIds(payload), {
        status: 'skipped',
        error_message: 'Document not openable by the reader'
      })
      logger.info({ msgId }, 'Email skipped; the reader cannot open the document')
      return true
    }

    if (!messageActive) {
      await settleStatuses(emailQueueIds(payload), {
        status: 'skipped',
        error_message: 'Message deleted'
      })
      logger.info({ msgId, messageId: payload.message_id }, 'Email skipped; message deleted')
      return true
    }

    // Resolve human Pad title and Heading label purely from cardData.outline (zero Y.Doc decode).
    const documentName = link.title?.trim() || link.slug || undefined
    let channelName: string | undefined
    if (payload.channel_id && link.documentId) {
      try {
        const chMeta = await readChannelMeta(client, payload.channel_id, ctx)
        const headingId = chMeta?.heading_id ?? payload.channel_id
        channelName = resolveHeadingLabel(link.cardData, link.documentId, headingId) ?? undefined
      } catch (err) {
        // Context label is decoration; never defer mail on a failed channel heading lookup.
        logger.warn({ err, msgId, channelId: payload.channel_id }, 'Channel heading lookup failed')
      }
    }

    try {
      const anchorIso = resolveAnchorDate(payload.enqueued_at, now).toISOString()
      const emailPayload: NotificationEmailRequest = {
        queue_id: queueId,
        to,
        recipient_name: payload.recipient_name || '',
        recipient_id: payload.recipient_id || '',
        sender_name: payload.sender_name || 'Someone',
        sender_id: payload.sender_id,
        sender_avatar_url:
          resolveUserAvatarUrl(
            {
              id: payload.sender_id,
              avatarUrl: payload.sender_avatar_url,
              avatarUpdatedAt: payload.sender_avatar_updated_at
            },
            resolveSupabaseUrl()
          ) ?? undefined,
        notification_type: normaliseNotificationType(payload.notification_type),
        message_preview: payload.message_preview || '',
        document_id: link.documentId,
        document_name: documentName,
        channel_id: payload.channel_id || undefined,
        channel_name: channelName,
        action_url: link.url
      }

      // Without Redis the send runs inline and settles its row; its failure is
      // final, so the message is acked and never sent a second time.
      const queued = await enqueue(
        { type: 'notification', payload: emailPayload, created_at: anchorIso },
        `email-${queueId}`
      )

      logger.debug(
        { msgId, queued, to: maskEmail(to), type: payload.notification_type },
        'Email notification queued from pgmq'
      )
      return true
    } catch (err) {
      logger.error({ err, msgId }, 'Error processing email queue message')
      captureUnknown(err)
      // Keep row in 'processing' on transient pgmq retries; `onPoison` settles 'failed' once exhausted.
      return false
    }
  }

  return createPgmqConsumer<EmailQueuePayload, EmailBatchPrefetch>({
    label: 'email',
    logger,
    readRpc: 'consume_email_queue',
    ackRpc: 'ack_email_message',
    pollIntervalMs: POLL_INTERVAL_MS,
    batchSize: BATCH_SIZE,
    visibilityTimeout: VISIBILITY_TIMEOUT,
    concurrency: EMAIL_PGMQ_CONCURRENCY,
    maxReadCount: EMAIL_PGMQ_MAX_READ_COUNT,
    getClient: deps.getClient,
    prepareBatch: createEmailBatchPrefetcher({ prisma: deps.prisma, now, logger }),
    onPoison: async (payload, msgId, readCt) => {
      await settleStatuses(emailQueueIds(payload), {
        status: 'failed',
        error_message: maskEmailsIn(
          `pgmq message ${msgId} exceeded maxReadCount (${readCt}/${EMAIL_PGMQ_MAX_READ_COUNT})`
        )
      })
    },
    processMessage: async (payload, msgId, ctx) => {
      const client = ctx.getClient()
      if (!client) return false

      // An unparseable time gives NaN, and NaN is never older: it counts as fresh.
      const ageMs = now() - Date.parse(payload.enqueued_at)
      if (ageMs > EMAIL_MAX_AGE_MS) {
        await settleStatuses(emailQueueIds(payload), {
          status: 'skipped',
          error_message: 'stale'
        })
        logger.info({ msgId, ageMs, type: payload.type }, 'Stale email message skipped')
        return true
      }

      return payload.type === 'digest'
        ? processDigestMessage(client, msgId, payload, ctx)
        : processNotificationMessage(client, msgId, payload, ctx)
    }
  })
}
