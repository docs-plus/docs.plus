/**
 * Poll/ack/metrics/lifecycle live in the shared createPgmqConsumer; this module
 * owns email-specific message mapping, per-batch decode caching, large-decode
 * gating, zero-decode heading resolution, adaptive digest planning, and status settles.
 */

import { fitDigestDocuments } from '@docs.plus/email-templates'
import type { SupabaseClient } from '@supabase/supabase-js'

import { config } from '../../config/env'
import { createComputeDocumentChanges } from '../../modules/document-changes/domain/computeDocumentChanges'
import type { ComputeDocumentChanges, ComputeOutcome } from '../../modules/document-changes/types'
import type {
  DigestDocument,
  DigestEmailRequest,
  NotificationEmailRequest,
  NotificationType
} from '../../types/email.types'
import { chatLink, type ChatSource } from '../chatLink'
import { captureUnknown } from '../instrument'
import { acquireLargeDecode, LARGE_DECODE_BYTES, LARGE_DECODE_WAIT_MS } from '../largeDecodeGate'
import { emailLogger } from '../logger'
import { maskEmail, maskEmailsIn } from '../maskEmail'
import { largeDecodeTotal } from '../metrics'
import { type PadLinkRow, readPadLinkRows } from '../padLink'
import {
  cachedInBatch,
  createPgmqConsumer,
  deterministicJobId,
  isMessageActive,
  type PgmqConsumerContext
} from '../pgmqConsumer'
import { prisma } from '../prisma'
import { getOwnerProfiles } from '../profiles'
import { getRedisClient } from '../redis'
import { resolveUnsubscribe, updateSupabaseEmailStatuses } from './delivery'
import {
  buildDigestDocuments,
  CONTENT_CHANGE_TYPE,
  decideDigestOutcome,
  digestDocumentId,
  type DigestDocumentMeta,
  type DigestRawNotification,
  enrichDigestDocuments,
  normaliseDigestFrequency,
  parseLastVisitStamp,
  planDigestMails,
  resolveHeadingLabel,
  visibleDigestDocuments
} from './digest'
import { queueEmail } from './queue'
import { readDigestGrouping, readDigestMaxKb } from './settings'

const POLL_INTERVAL_MS = 2000
const BATCH_SIZE = 50
const VISIBILITY_TIMEOUT = 180 // Seconds before message becomes visible again (covers slow digest compute)
const EMAIL_PGMQ_CONCURRENCY = 2
const EMAIL_PGMQ_MAX_READ_COUNT = 3

interface EmailQueuePayload {
  queue_id?: string
  to?: string
  recipient_name?: string
  recipient_id?: string
  sender_name?: string
  sender_id?: string
  sender_avatar_url?: string | null
  notification_type?: string
  message_preview?: string
  channel_id?: string | null
  /** The exact-case documentId and the message; both absent on a row queued before #647. */
  workspace_id?: string | null
  message_id?: string | null
  enqueued_at: string
  // Set by compile_digest_emails; absent on a single-notification payload.
  type?: 'digest'
  recipient_email?: string
  frequency?: string
  queue_ids?: string[]
  notifications?: DigestRawNotification[]
}

/** Building this only makes closures, so one set for the process is enough. */
const computeDocumentChanges = createComputeDocumentChanges({
  prisma,
  logger: emailLogger,
  getOwnerProfiles
})

/** Anchor digest `now` and `created_at` to `payload.enqueued_at` so redeliveries preserve dedupe. */
function resolveAnchorDate(enqueuedAt: string | undefined): Date {
  const parsed = enqueuedAt ? Date.parse(enqueuedAt) : Number.NaN
  return Number.isNaN(parsed) ? new Date() : new Date(parsed)
}

/**
 * Wraps `computeDocumentChanges` with a per-batch `(documentId, since, until, scope)` cache
 * and gates uncached decodes through `acquireLargeDecode` so concurrent digest workers
 * cannot double-decode multi-MB snapshots in parallel.
 */
function createBatchComputeChanges(
  batchCache: Map<string, unknown>,
  metaById: Map<string, DigestDocumentMeta>
): ComputeDocumentChanges {
  return (request) => {
    const cacheKey = `changes:${request.documentId}|${request.since.toISOString()}|${request.until.toISOString()}|${request.scope}`
    const headBytes = metaById.get(request.documentId)?.headBytes ?? 0
    // computeDocumentChanges decodes baseline + head (2 snapshots). Fail-safe to gate when size unknown.
    const estimatedBytes = headBytes > 0 ? headBytes * 2 : LARGE_DECODE_BYTES

    return cachedInBatch<ComputeOutcome>(batchCache, cacheKey, async () => {
      const release = await acquireLargeDecode(estimatedBytes, LARGE_DECODE_WAIT_MS, (outcome) =>
        largeDecodeTotal.inc({ route: 'worker-digest-changes', outcome })
      )
      if (!release) {
        throw new Error('Large decode gate timed out for digest change compute')
      }
      try {
        return await computeDocumentChanges(request)
      } finally {
        release()
      }
    })
  }
}

interface WorkspaceMemberVisitRow {
  last_connection_closed_at: string | null
}

/**
 * The window starts where the reader left, so it deliberately diverges from the
 * roster's `get_document_members`. That one answers "Last seen", where an
 * arrival is right. Membership lives in Supabase, so Prisma cannot answer this.
 */
async function readDigestLastVisits(
  client: SupabaseClient,
  recipientId: string,
  documentIds: string[]
): Promise<Map<string, Date | null>> {
  const visits = new Map<string, Date | null>()
  if (!recipientId || documentIds.length === 0) return visits

  const { data, error } = await client
    .from('workspace_members')
    .select('workspace_id, last_connection_closed_at')
    .eq('member_id', recipientId)
    // The exact-case documentId. workspace_slug is lower(documentId) and matches nothing here.
    .in('workspace_id', documentIds)
    .is('left_at', null)

  if (error) {
    // No Last left means the frequency window, so a failed read widens the
    // window rather than costing the reader the block.
    emailLogger.warn({ err: error, recipientId }, 'Digest last-visit read failed')
    return visits
  }

  for (const row of (data ?? []) as (WorkspaceMemberVisitRow & { workspace_id: string })[]) {
    visits.set(row.workspace_id, parseLastVisitStamp(row.last_connection_closed_at))
  }
  return visits
}

/**
 * No single business id exists, so the BullMQ jobId is hashed from the recipient,
 * frequency, resolved mode (`aggregate` vs `docKey`), and the message's whole queue id list.
 * Transient errors leave un-handed-off rows in `processing` until `onPoison` settles them.
 */
async function processDigestMessage(
  client: SupabaseClient,
  msgId: number,
  payload: EmailQueuePayload,
  ctx: PgmqConsumerContext
): Promise<boolean> {
  const appUrl = config.email.appUrl

  const now = resolveAnchorDate(payload.enqueued_at)
  const anchorIso = now.toISOString()
  const anchorSeconds = Math.floor(now.getTime() / 1000)
  const anchorYear = now.getUTCFullYear()
  const frequency = normaliseDigestFrequency(payload.frequency)
  const recipientId = payload.recipient_id || ''

  try {
    const notifications = payload.notifications || []
    const queueIds = pgmqQueueIds(payload)

    // One batched read for the whole message, filtered by the audience rule
    // once. The name, every link and the block then read the same answer, so a
    // document the reader cannot open leaves the digest whole.
    let metaById = new Map<string, DigestDocumentMeta>()
    let metaReadFailed = false
    try {
      const ids = [...new Set(notifications.flatMap((n) => digestDocumentId(n) ?? []))]
      metaById = visibleDigestDocuments(await readPadLinkRows(prisma, ids), recipientId)
    } catch (err) {
      emailLogger.error({ err, msgId }, 'Digest metadata read failed')
      metaReadFailed = true
    }

    // Pure and built before compute, so the enrichment fallback below still carries pad links.
    const { documents: built, queueIdsByDocument } = buildDigestDocuments(
      notifications,
      metaById,
      appUrl
    )
    let enriched: DigestDocument[] = built
    try {
      enriched = await enrichDigestDocuments(built, {
        computeChanges: createBatchComputeChanges(ctx.batchCache, metaById),
        readLastVisits: (reader, documentIds) => readDigestLastVisits(client, reader, documentIds),
        logger: emailLogger,
        appUrl,
        recipientId,
        frequency,
        now,
        retentionDays: config.worker.autosaveRetentionDays
      })
    } catch (err) {
      // The section list is an extra, not the answer to a privacy question, so
      // the digest still sends with the plain "changed since" line.
      emailLogger.warn({ err, msgId }, 'Digest content-change enrichment failed')
      enriched = built
    }

    const outcome = decideDigestOutcome({ documents: enriched, metaReadFailed })

    if (outcome.kind === 'defer') {
      emailLogger.warn(
        { msgId, to: maskEmail(payload.recipient_email) },
        'Digest deferred; metadata read failed'
      )
      return false
    }

    if (outcome.kind === 'skip') {
      await updateSupabaseEmailStatuses(queueIds, {
        status: 'skipped',
        error_message: 'No digest content'
      })
      emailLogger.info({ msgId, to: maskEmail(payload.recipient_email) }, 'Digest email skipped')
      return true
    }

    const redis = getRedisClient()
    const [grouping, maxKb] = await Promise.all([readDigestGrouping(redis), readDigestMaxKb(redis)])
    const plan = planDigestMails(outcome.documents, { grouping, queueIds, queueIdsByDocument })
    const maxBytes = maxKb * 1024
    const queueKey = [...queueIds].sort().join(',')

    for (const { documents, queueIds: mailQueueIds } of plan.mails) {
      const resolvedAggregate = documents.length > 1
      const docKey = documents.map((document) => document.workspace_id).join(',')
      const singleDocId = resolvedAggregate ? undefined : documents[0]?.workspace_id
      const footer = recipientId
        ? resolveUnsubscribe(recipientId, 'digest', anchorSeconds, {
            documentId: singleDocId,
            includeWeekly: frequency === 'daily'
          })?.footer
        : undefined
      const fitted = fitDigestDocuments(
        {
          recipientName: payload.recipient_name || 'User',
          frequency,
          documents,
          periodEnd: anchorIso,
          footer,
          appUrl,
          year: anchorYear
        },
        maxBytes
      )
      const queueIdsByDoc = queueIdsByDocument
        ? Object.fromEntries(
            documents
              .map(
                (doc) => [doc.workspace_id, queueIdsByDocument.get(doc.workspace_id) ?? []] as const
              )
              .filter(([, ids]) => ids.length > 0)
          )
        : undefined
      const digestPayload: DigestEmailRequest = {
        to: payload.recipient_email!,
        recipient_name: payload.recipient_name || 'User',
        recipient_id: payload.recipient_id!,
        frequency,
        documents: fitted,
        period_end: anchorIso,
        queue_ids: mailQueueIds,
        ...(queueIdsByDoc && Object.keys(queueIdsByDoc).length > 0
          ? { queue_ids_by_doc: queueIdsByDoc }
          : {})
      }
      // Key digest jobId on the resolved mode so `'auto'` matches `'document'`/`'aggregate'` consistently.
      const idempotencyJobId = resolvedAggregate
        ? deterministicJobId('digest', payload.recipient_id, payload.frequency, queueKey)
        : deterministicJobId('digest', payload.recipient_id, payload.frequency, docKey, queueKey)
      // Without Redis the send runs inline and settles its rows; its failure is final.
      await queueEmail(
        { type: 'digest', payload: digestPayload, created_at: anchorIso },
        idempotencyJobId
      )
    }

    // A mailed row stays 'processing' until the email worker hears from the provider.
    // Settled after the loop, so a failed enqueue leaves these rows in 'processing' for retry.
    await updateSupabaseEmailStatuses(plan.leftOver, {
      status: 'skipped',
      error_message: 'Not in any digest mail'
    })
    emailLogger.info(
      {
        msgId,
        grouping,
        mails: plan.mails.length,
        skipped: plan.leftOver.length,
        to: maskEmail(payload.recipient_email),
        notifications: notifications.length
      },
      'Digest email queued from pgmq'
    )
    return true
  } catch (err) {
    emailLogger.error({ err, msgId }, 'Error processing digest queue message')
    // Keep rows in 'processing' on transient pgmq retries; `onPoison` settles 'failed' once exhausted.
    return false
  }
}

interface ChannelMeta {
  workspace_id: string | null
  heading_id: string | null
}

/** Per-batch cached read of `(workspace_id, heading_id)` for a channel. */
function readChannelMeta(
  client: SupabaseClient,
  channelId: string,
  batchCache: Map<string, unknown>
): Promise<ChannelMeta | null> {
  return cachedInBatch(batchCache, `channel:${channelId}`, async () => {
    const { data, error } = await client
      .from('channels')
      .select('workspace_id, heading_id')
      .eq('id', channelId)
      .maybeSingle()
    if (error) throw error
    if (!data) return null
    return {
      workspace_id: (data.workspace_id as string | null) ?? null,
      heading_id: (data.heading_id as string | null) ?? null
    }
  })
}

/** Per-batch cached read of one document's link metadata row (avoids N+1 on fan-outs). */
function readPadRow(
  documentId: string,
  batchCache: Map<string, unknown>
): Promise<PadLinkRow | null> {
  return cachedInBatch(batchCache, `pad:${documentId}`, async () => {
    const rows = await readPadLinkRows(prisma, [documentId])
    return rows[0] ?? null
  })
}

/** A row queued before #647 names only its channel, so the document comes from there. */
async function readChannelSource(
  client: SupabaseClient,
  channelId: string,
  batchCache: Map<string, unknown>
): Promise<ChatSource | null> {
  const meta = await readChannelMeta(client, channelId, batchCache)
  return { documentId: meta?.workspace_id ?? null, messageId: null }
}

/** queue_id (the email_queue row id) is the stable BullMQ jobId. */
async function processNotificationMessage(
  client: SupabaseClient,
  msgId: number,
  payload: EmailQueuePayload,
  ctx: PgmqConsumerContext
): Promise<boolean> {
  // A content_change is digest-only: this chat-shaped mail cannot show a change.
  // One SQL line keeps carriers out of this path, and that line is hand-deployed,
  // so refusing here costs at most one carrier on a mis-ordered deploy.
  if (payload.notification_type === CONTENT_CHANGE_TYPE) {
    await updateSupabaseEmailStatuses(pgmqQueueIds(payload), {
      status: 'skipped',
      error_message: 'content_change is digest-only'
    })
    emailLogger.warn({ msgId }, 'Refused a content_change on the immediate path')
    return true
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
          readSource: () => readChannelSource(client, payload.channel_id || '', ctx.batchCache),
          readPadRow: (documentId) => readPadRow(documentId, ctx.batchCache)
        },
        config.email.appUrl
      ),
      payload.message_id
        ? isMessageActive(client, payload.message_id, ctx.batchCache)
        : Promise.resolve(true)
    ])
  } catch (err) {
    emailLogger.warn({ err, msgId }, 'Email link or message lookup failed; deferred')
    return false
  }

  if (link.kind === 'leave-out') {
    await updateSupabaseEmailStatuses(pgmqQueueIds(payload), {
      status: 'skipped',
      error_message: 'Document not openable by the reader'
    })
    emailLogger.info({ msgId }, 'Email skipped; the reader cannot open the document')
    return true
  }

  if (!messageActive) {
    await updateSupabaseEmailStatuses(pgmqQueueIds(payload), {
      status: 'skipped',
      error_message: 'Message deleted'
    })
    emailLogger.info({ msgId, messageId: payload.message_id }, 'Email skipped; message deleted')
    return true
  }

  // Resolve human Pad title and Heading label purely from cardData.outline (zero Y.Doc decode).
  const documentName = link.title?.trim() || link.slug || undefined
  let channelName: string | undefined
  if (payload.channel_id && link.documentId) {
    try {
      const chMeta = await readChannelMeta(client, payload.channel_id, ctx.batchCache)
      const headingId = chMeta?.heading_id ?? payload.channel_id
      channelName = resolveHeadingLabel(link.cardData, link.documentId, headingId) ?? undefined
    } catch (err) {
      // Context label is decoration; never defer mail on a failed channel heading lookup.
      emailLogger.warn(
        { err, msgId, channelId: payload.channel_id },
        'Channel heading lookup failed'
      )
    }
  }

  try {
    const anchorIso = resolveAnchorDate(payload.enqueued_at).toISOString()
    const emailPayload: NotificationEmailRequest = {
      queue_id: payload.queue_id!,
      to: payload.to!,
      recipient_name: payload.recipient_name || '',
      recipient_id: payload.recipient_id || '',
      sender_name: payload.sender_name || 'Someone',
      sender_id: payload.sender_id,
      sender_avatar_url: payload.sender_avatar_url || undefined,
      notification_type: (payload.notification_type as NotificationType) || 'message',
      message_preview: payload.message_preview || '',
      document_id: link.documentId,
      document_name: documentName,
      channel_id: payload.channel_id || undefined,
      channel_name: channelName,
      action_url: link.url
    }

    // Without Redis the send runs inline and settles its row; its failure is
    // final, so the message is acked and never sent a second time.
    const queued = await queueEmail(
      { type: 'notification', payload: emailPayload, created_at: anchorIso },
      payload.queue_id ? `email-${payload.queue_id}` : undefined
    )

    emailLogger.debug(
      { msgId, queued, to: maskEmail(payload.to), type: payload.notification_type },
      'Email notification queued from pgmq'
    )
    return true
  } catch (err) {
    emailLogger.error({ err, msgId }, 'Error processing email queue message')
    captureUnknown(err)
    // Keep row in 'processing' on transient pgmq retries; `onPoison` settles 'failed' once exhausted.
    return false
  }
}

/**
 * An `invalid` config or a worker outage can stop this consumer for days.
 * Mail older than this would tell people about things they already read.
 */
const EMAIL_MAX_AGE_MS = 24 * 60 * 60 * 1000

const pgmqQueueIds = (payload: EmailQueuePayload): string[] => {
  if (payload.type === 'digest') return payload.queue_ids || []
  return payload.queue_id ? [payload.queue_id] : []
}

const consumer = createPgmqConsumer<EmailQueuePayload>({
  label: 'email',
  logger: emailLogger,
  readRpc: 'consume_email_queue',
  ackRpc: 'ack_email_message',
  pollIntervalMs: POLL_INTERVAL_MS,
  batchSize: BATCH_SIZE,
  visibilityTimeout: VISIBILITY_TIMEOUT,
  concurrency: EMAIL_PGMQ_CONCURRENCY,
  maxReadCount: EMAIL_PGMQ_MAX_READ_COUNT,
  onPoison: async (payload, msgId, readCt) => {
    await updateSupabaseEmailStatuses(pgmqQueueIds(payload), {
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
    const ageMs = Date.now() - Date.parse(payload.enqueued_at)
    if (ageMs > EMAIL_MAX_AGE_MS) {
      await updateSupabaseEmailStatuses(pgmqQueueIds(payload), {
        status: 'skipped',
        error_message: 'stale'
      })
      emailLogger.info({ msgId, ageMs, type: payload.type }, 'Stale email message skipped')
      return true
    }

    return payload.type === 'digest'
      ? processDigestMessage(client, msgId, payload, ctx)
      : processNotificationMessage(client, msgId, payload, ctx)
  }
})

/** Call this only from hocuspocus-worker, NOT from rest-api. */
export function startEmailQueueConsumer(): boolean {
  return consumer.start()
}

export function stopEmailQueueConsumer(): Promise<void> {
  return consumer.stop()
}

export function getEmailQueueConsumerHealth() {
  return consumer.getHealth()
}
