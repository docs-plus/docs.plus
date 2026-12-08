/**
 * Worker-only email pgmq adapter: 50-message batch prefetch, immediate notification mapping,
 * and port wiring into `./digest.ts`. Strictly `hocuspocus-worker`-only.
 */

import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import type { Logger } from 'pino'

import { config } from '../../config/env'
import type { PrismaClient } from '../../generated/prisma/client'
import { createComputeDocumentChanges } from '../../modules/document-changes/domain/computeDocumentChanges'
import type { ComputeDocumentChanges, ComputeOutcome } from '../../modules/document-changes/types'
import type { NotificationEmailRequest } from '../../types/email.types'
import { parseLastVisitStamp } from '../changeWindow'
import { chatLink, type ChatSource } from '../chatLink'
import { captureUnknown } from '../instrument'
import { WORKER_LARGE_DECODE_WAIT_MS } from '../largeDecodeGate'
import { emailLogger } from '../logger'
import { maskEmail, maskEmailsIn } from '../maskEmail'
import { type PadLinkRow, readPadLinkRows } from '../padLink'
import {
  cachedInBatch,
  chunkIds,
  createPgmqConsumer,
  PGMQ_IN_CHUNK_SIZE,
  type PgmqConsumer,
  type PgmqConsumerContext,
  type PgmqMessage,
  type PgmqRpcClient,
  POSTGREST_MAX_ROWS,
  prefetchChunkedMap,
  prefetchPadLinkMap,
  readActiveMessageIds,
  readMessageActiveSingle,
  resolvePadRow,
  settleOrWarn
} from '../pgmqConsumer'
import { getOwnerProfiles } from '../profiles'
import { isUuid } from '../uuid'
import { emailQueueIds, updateSupabaseEmailStatuses } from './delivery'
import { deliverDigest, type DigestSettingsReader, readDigestSettings } from './digest'
import {
  CONTENT_CHANGE_TYPE,
  digestDocumentId,
  type DigestRawNotification,
  DOC_NOT_OPENABLE_REASON,
  isTransientComputeFailure,
  normaliseNotificationType,
  resolveAnchorDate,
  resolveHeadingLabel
} from './digestModel'
import { deterministicJobId, queueEmail } from './queue'

const POLL_INTERVAL_MS = 2000
const BATCH_SIZE = 50
const VISIBILITY_TIMEOUT = 180 // Seconds before message becomes visible again (covers slow digest compute)
const EMAIL_PGMQ_CONCURRENCY = 2
const EMAIL_PGMQ_MAX_READ_COUNT = 3
const WORKSPACE_MEMBERS_RECIPIENT_CHUNK_SIZE = 20
/** Mail older than this is skipped as stale so outages never send outdated alerts. */
const EMAIL_MAX_AGE_MS = 24 * 60 * 60 * 1000

export interface EmailQueuePayload {
  queue_id?: string
  to?: string
  recipient_name?: string
  recipient_id?: string
  recipient_avatar_url?: string | null
  recipient_avatar_updated_at?: string | null
  sender_name?: string
  sender_id?: string
  sender_avatar_url?: string | null
  sender_avatar_updated_at?: string | null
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

interface ChannelMeta {
  workspace_id: string | null
  heading_id: string | null
}

interface ChannelMetaRow extends ChannelMeta {
  id: string
}

interface WorkspaceMemberVisitRow {
  member_id?: string
  workspace_id: string
  last_connection_closed_at: string | null
}

interface EmailBatchPrefetch {
  /** `undefined` when the Prisma prefetch slice failed; present keys map missing rows to `null`. */
  padRows?: Map<string, PadLinkRow | null>
  /** `undefined` when the channel prefetch slice failed; present keys map missing rows to `null`. */
  channels?: Map<string, ChannelMeta | null>
  /** `undefined` when the active-message prefetch slice failed. Covers only `isUuid` IDs. */
  activeMessageIds?: ReadonlySet<string>
  /** `undefined` or missing recipient key when chunk failed or hit PostgREST 1000-row cap. */
  lastVisitsByRecipient?: Map<string, Map<string, Date | null>>
}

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

/** Single-recipient Last left read when the batch prefetch slice failed or truncated. */
async function readDigestLastVisitsSingle(
  client: PgmqRpcClient,
  recipientId: string,
  documentIds: string[],
  logger: Logger
): Promise<Map<string, Date | null>> {
  const visits = new Map<string, Date | null>()
  if (!recipientId || documentIds.length === 0) return visits

  const { data, error } = await client
    .from('workspace_members')
    .select('workspace_id, last_connection_closed_at')
    .eq('member_id', recipientId)
    .in('workspace_id', documentIds)
    .is('left_at', null)

  if (error) {
    logger.warn({ err: error, recipientId }, 'Digest last-visit read failed')
    return visits
  }

  for (const row of (data ?? []) as WorkspaceMemberVisitRow[]) {
    visits.set(row.workspace_id, parseLastVisitStamp(row.last_connection_closed_at))
  }
  return visits
}

/** Per-batch cached read of `(workspace_id, heading_id)` for a channel. */
function readChannelMeta(
  client: PgmqRpcClient,
  channelId: string,
  ctx: PgmqConsumerContext<EmailBatchPrefetch>
): Promise<ChannelMeta | null> {
  const channels = ctx.batch?.channels
  if (channels?.has(channelId)) {
    return Promise.resolve(channels.get(channelId) ?? null)
  }
  return cachedInBatch(ctx.batchCache, `channel:${channelId}`, async () => {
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

function prefetchChannelMetas(
  client: PgmqRpcClient,
  channelIds: readonly string[],
  logger: Logger
): Promise<Map<string, ChannelMeta | null> | undefined> {
  return prefetchChunkedMap<ChannelMetaRow, ChannelMeta | null>({
    ids: channelIds,
    // `channels.id` is varchar(36), so UUID filtering stays off here.
    filterUuid: false,
    fetchChunk: async (chunk) => {
      const { data, error } = await client
        .from('channels')
        .select('id, workspace_id, heading_id')
        .in('id', chunk)
      if (error) throw error
      return (data ?? []) as ChannelMetaRow[]
    },
    emptyValue: () => null,
    applyRow: (map, row) => {
      map.set(row.id, {
        workspace_id: row.workspace_id ?? null,
        heading_id: row.heading_id ?? null
      })
    },
    logger,
    label: 'Email batch channels'
  })
}

function prefetchDigestLastVisits(
  client: PgmqRpcClient,
  docIdsByRecipient: ReadonlyMap<string, ReadonlySet<string>>,
  logger: Logger
): Promise<Map<string, Map<string, Date | null>> | undefined> {
  return prefetchChunkedMap<WorkspaceMemberVisitRow, Map<string, Date | null>>({
    ids: [...docIdsByRecipient.keys()],
    chunkSize: WORKSPACE_MEMBERS_RECIPIENT_CHUNK_SIZE,
    filterUuid: true,
    maxRows: POSTGREST_MAX_ROWS,
    fetchChunk: async (recipientChunk) => {
      const docSet = new Set<string>()
      for (const r of recipientChunk) {
        for (const docId of docIdsByRecipient.get(r) ?? []) docSet.add(docId)
      }
      const docChunks = chunkIds([...docSet], PGMQ_IN_CHUNK_SIZE)
      if (docChunks.length === 0) return { rows: [], truncated: false }

      const rows: WorkspaceMemberVisitRow[] = []
      let truncated = false
      for (const docChunk of docChunks) {
        const { data, error } = await client
          .from('workspace_members')
          .select('member_id, workspace_id, last_connection_closed_at')
          .in('member_id', recipientChunk)
          .in('workspace_id', docChunk)
          .is('left_at', null)
        if (error) throw error
        const chunkRows = (data ?? []) as WorkspaceMemberVisitRow[]
        if (chunkRows.length >= POSTGREST_MAX_ROWS) {
          truncated = true
          break
        }
        rows.push(...chunkRows)
      }
      return { rows, truncated }
    },
    emptyValue: () => new Map(),
    applyRow: (byRecipient, row) => {
      if (!row.member_id) return
      byRecipient
        .get(row.member_id)
        ?.set(row.workspace_id, parseLastVisitStamp(row.last_connection_closed_at))
    },
    logger,
    label: 'Email batch workspace_members'
  })
}

async function resolvePadRowsBatch(
  prisma: Pick<PrismaClient, 'documentMetadata'>,
  documentIds: string[],
  ctx: PgmqConsumerContext<EmailBatchPrefetch>
): Promise<PadLinkRow[]> {
  if (documentIds.length === 0) return []
  const padRows = ctx.batch?.padRows
  const uniqueIds = [...new Set(documentIds)]
  const missing = uniqueIds.filter((id) => !padRows?.has(id) && !ctx.batchCache.has(`pad:${id}`))

  const batchFetch =
    missing.length > 0
      ? readPadLinkRows(prisma, missing).then(
          (rows) => new Map(rows.map((row) => [row.documentId, row]))
        )
      : null

  const rows = await Promise.all(
    uniqueIds.map((id) => {
      if (padRows?.has(id)) return padRows.get(id) ?? null
      return cachedInBatch<PadLinkRow | null>(ctx.batchCache, `pad:${id}`, () =>
        batchFetch ? batchFetch.then((byId) => byId.get(id) ?? null) : Promise.resolve(null)
      )
    })
  )

  return rows.filter((row): row is PadLinkRow => row !== null)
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

  /** Prefetches all 4 batch slices with `Promise.allSettled` isolation plus wave-2 pad lookups. */
  async function prepareBatch(
    messages: readonly PgmqMessage<EmailQueuePayload>[],
    ctx: { getClient: () => PgmqRpcClient | null }
  ): Promise<EmailBatchPrefetch> {
    const client = ctx.getClient()
    if (!client) return {}

    const knownDocIds = new Set<string>()
    const channelIds = new Set<string>()
    const messageIds = new Set<string>()
    const digestDocIdsByRecipient = new Map<string, Set<string>>()

    const currentNow = now()
    for (const { payload } of messages) {
      if (currentNow - Date.parse(payload.enqueued_at) > EMAIL_MAX_AGE_MS) continue
      if (payload.type !== 'digest' && payload.notification_type === CONTENT_CHANGE_TYPE) continue

      if (payload.type === 'digest') {
        const docIds = (payload.notifications ?? []).flatMap((n) => digestDocumentId(n) ?? [])
        for (const id of docIds) knownDocIds.add(id)
        if (payload.recipient_id && docIds.length > 0) {
          let set = digestDocIdsByRecipient.get(payload.recipient_id)
          if (!set) {
            set = new Set()
            digestDocIdsByRecipient.set(payload.recipient_id, set)
          }
          for (const id of docIds) set.add(id)
        }
      } else {
        if (payload.workspace_id) knownDocIds.add(payload.workspace_id)
        if (payload.channel_id) channelIds.add(payload.channel_id)
        if (payload.message_id) messageIds.add(payload.message_id)
      }
    }

    const [padRes, channelRes, activeMsgRes, visitsRes] = await Promise.allSettled([
      prefetchPadLinkMap(deps.prisma, [...knownDocIds]),
      prefetchChannelMetas(client, [...channelIds], logger),
      readActiveMessageIds(client, [...messageIds]),
      prefetchDigestLastVisits(client, digestDocIdsByRecipient, logger)
    ])

    const batch: EmailBatchPrefetch = {
      padRows: settleOrWarn(padRes, logger, 'Email batch pad metadata prefetch failed'),
      channels: settleOrWarn(channelRes, logger, 'Email batch channels prefetch failed'),
      activeMessageIds: settleOrWarn(
        activeMsgRes,
        logger,
        'Email batch active messages prefetch failed'
      ),
      lastVisitsByRecipient: settleOrWarn(
        visitsRes,
        logger,
        'Email batch last-visit prefetch failed'
      )
    }

    // Wave 2: only when pre-#647 notifications surfaced extra `workspace_id` via `channels`.
    if (batch.channels && batch.padRows) {
      const extraDocIds = new Set<string>()
      for (const meta of batch.channels.values()) {
        if (meta?.workspace_id && !batch.padRows.has(meta.workspace_id)) {
          extraDocIds.add(meta.workspace_id)
        }
      }
      if (extraDocIds.size > 0) {
        try {
          await prefetchPadLinkMap(deps.prisma, [...extraDocIds], batch.padRows)
        } catch (err) {
          logger.warn({ err }, 'Email batch wave-2 pad metadata prefetch failed')
        }
      }
    }

    return batch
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

  /** Thin pgmq transport adapter delegating Change digest logic to `./digest.ts`. */
  async function processDigestMessage(
    client: PgmqRpcClient,
    msgId: number,
    payload: EmailQueuePayload,
    ctx: PgmqConsumerContext<EmailBatchPrefetch>
  ): Promise<boolean> {
    const outcome = await deliverDigest(
      {
        recipientId: payload.recipient_id,
        recipientEmail: payload.recipient_email,
        recipientName: payload.recipient_name,
        recipientAvatarUrl: payload.recipient_avatar_url,
        recipientAvatarUpdatedAt: payload.recipient_avatar_updated_at,
        frequency: payload.frequency,
        enqueuedAt: payload.enqueued_at,
        queueIds: emailQueueIds(payload),
        notifications: payload.notifications ?? [],
        allowDefer: ctx.readCt < EMAIL_PGMQ_MAX_READ_COUNT,
        logContext: { msgId }
      },
      {
        readPadRows: (ids) => resolvePadRowsBatch(deps.prisma, ids, ctx),
        readLastVisits: (reader, documentIds) => {
          const prefetched = ctx.batch?.lastVisitsByRecipient?.get(reader)
          if (prefetched) return Promise.resolve(prefetched)
          return readDigestLastVisitsSingle(client, reader, documentIds, logger)
        },
        computeChanges: createBatchComputeChanges(ctx.batchCache),
        readSettings: () =>
          cachedInBatch(ctx.batchCache, 'digest-settings', () => readDigestSettings(deps.redis)),
        buildJobId: (...fields) => deterministicJobId('digest', ...fields),
        enqueueMail: enqueue,
        settleStatuses,
        appUrl: resolveAppUrl(),
        supabaseUrl: resolveSupabaseUrl(),
        retentionDays: resolveRetentionDays(),
        now,
        logger
      }
    )

    const maskedTo = payload.recipient_email ? maskEmail(payload.recipient_email) : undefined

    if (outcome.status === 'skipped') {
      if (outcome.reason === 'missing-recipient') {
        logger.warn({ msgId }, 'Digest skipped; missing recipient email or id')
      } else {
        logger.info({ msgId, to: maskedTo }, 'Digest email skipped')
      }
      return true
    }

    if (outcome.status === 'deferred') {
      if (outcome.reason === 'all-changes-failed') {
        logger.warn(
          {
            msgId,
            failedChangeDocIds: outcome.failedChangeDocIds,
            readCt: ctx.readCt,
            to: maskedTo
          },
          'Digest has no surviving content after change compute failure'
        )
      } else if (outcome.reason !== 'error') {
        logger.warn({ msgId, reason: outcome.reason, to: maskedTo }, 'Digest deferred for retry')
      }
      return false
    }

    logger.info(
      {
        msgId,
        grouping: outcome.grouping,
        mails: outcome.mails,
        skipped: outcome.skipped,
        failed: outcome.failed,
        to: maskedTo,
        notifications: payload.notifications?.length ?? 0
      },
      'Digest email queued from pgmq'
    )
    return true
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
        error_message: DOC_NOT_OPENABLE_REASON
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
    prepareBatch,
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
