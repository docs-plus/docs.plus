/**
 * Email-specific pgmq 50-message batch prefetch and per-message fallback readers.
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { PadLinkRow } from '../padLink'
import {
  cachedInBatch,
  chunkIds,
  PGMQ_IN_CHUNK_SIZE,
  type PgmqConsumerContext,
  type PgmqMessage,
  type PgmqRpcClient,
  POSTGREST_MAX_ROWS,
  prefetchChunkedMap,
  prefetchPadLinkMap,
  readActiveMessageIds,
  settleOrWarn
} from '../pgmqConsumer'
import {
  CONTENT_CHANGE_TYPE,
  digestDocumentId,
  type DigestRawNotification,
  parseLastVisitStamp
} from './digest'

const WORKSPACE_MEMBERS_RECIPIENT_CHUNK_SIZE = 20

/** Mail older than this is skipped as stale so outages never send outdated alerts. */
export const EMAIL_MAX_AGE_MS = 24 * 60 * 60 * 1000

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

export interface ChannelMeta {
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

export interface EmailBatchPrefetch {
  /** `undefined` when the Prisma prefetch slice failed; present keys map missing rows to `null`. */
  padRows?: Map<string, PadLinkRow | null>
  /** `undefined` when the channel prefetch slice failed; present keys map missing rows to `null`. */
  channels?: Map<string, ChannelMeta | null>
  /** `undefined` when the active-message prefetch slice failed. Covers only `isUuid` IDs. */
  activeMessageIds?: ReadonlySet<string>
  /** `undefined` or missing recipient key when chunk failed or hit PostgREST 1000-row cap. */
  lastVisitsByRecipient?: Map<string, Map<string, Date | null>>
}

/** Single-recipient Last left read when the batch prefetch slice failed or truncated. */
export async function readDigestLastVisitsSingle(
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
export function readChannelMeta(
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

/** Builds the email `prepareBatch` callback isolating all 4 prefetch slices plus wave-2 pad lookups. */
export function createEmailBatchPrefetcher(deps: {
  prisma: Pick<PrismaClient, 'documentMetadata'>
  now: () => number
  logger: Logger
}) {
  return async function prepareBatch(
    messages: readonly PgmqMessage<EmailQueuePayload>[],
    ctx: { getClient: () => PgmqRpcClient | null }
  ): Promise<EmailBatchPrefetch> {
    const client = ctx.getClient()
    if (!client) return {}

    const knownDocIds = new Set<string>()
    const channelIds = new Set<string>()
    const messageIds = new Set<string>()
    const digestDocIdsByRecipient = new Map<string, Set<string>>()

    const currentNow = deps.now()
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
      prefetchChannelMetas(client, [...channelIds], deps.logger),
      readActiveMessageIds(client, [...messageIds]),
      prefetchDigestLastVisits(client, digestDocIdsByRecipient, deps.logger)
    ])

    const batch: EmailBatchPrefetch = {
      padRows: settleOrWarn(padRes, deps.logger, 'Email batch pad metadata prefetch failed'),
      channels: settleOrWarn(channelRes, deps.logger, 'Email batch channels prefetch failed'),
      activeMessageIds: settleOrWarn(
        activeMsgRes,
        deps.logger,
        'Email batch active messages prefetch failed'
      ),
      lastVisitsByRecipient: settleOrWarn(
        visitsRes,
        deps.logger,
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
          deps.logger.warn({ err }, 'Email batch wave-2 pad metadata prefetch failed')
        }
      }
    }

    return batch
  }
}
