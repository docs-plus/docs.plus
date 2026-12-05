/**
 * Direct pgmq -> Web Push consumer (no BullMQ hop).
 * Owns 50-message batch prefetch, stale-skip, immediate per-message PushSentLog
 * idempotency, and direct dispatch. Strictly `hocuspocus-worker`-only.
 */

import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import type { PushNotificationRequest } from '../../types/push.types'
import { chatLink, type ChatSource } from '../chatLink'
import { captureUnknown } from '../instrument'
import { pushLogger } from '../logger'
import type { PadLinkRow } from '../padLink'
import {
  createPgmqConsumer,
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
import { isUuid } from '../uuid'
import { type ActivePushSubscriptionRow, PUSH_PLATFORMS, sendPushNotification } from './sender'

const POLL_INTERVAL_MS = 2000
const BATCH_SIZE = 50
const VISIBILITY_TIMEOUT = 30 // Seconds before message becomes visible again
const PUSH_CONCURRENCY = 5
const PUSH_MAX_READ_COUNT = 3
const PUSH_MAX_AGE_MS = 6 * 60 * 60 * 1000
const PUSH_SUBS_USER_CHUNK_SIZE = 25

export interface PushQueuePayload {
  notification_id: string
  user_id: string
  type: string
  sender_name: string | null
  sender_avatar: string | null
  message_preview: string | null
  action_url: string
  channel_id: string | null
  message_id?: string | null
  enqueued_at: string
}

interface RawNotificationRow {
  id: string
  message_id: string | null
  channel: { workspace_id: string | null } | Array<{ workspace_id: string | null }> | null
  message: { deleted_at: string | null } | Array<{ deleted_at: string | null }> | null
}

interface PushBatchPrefetch {
  notifications?: Map<string, ChatSource | null>
  subscriptionsByUser?: Map<string, ActivePushSubscriptionRow[]>
  sentKeys?: Map<string, number>
  padRows?: Map<string, PadLinkRow | null>
  activeMessageIds?: ReadonlySet<string>
  prefetchedMessageIds?: ReadonlySet<string>
  deactivatedIds: Set<string>
}

export interface PushPgmqConsumerDeps {
  prisma: Pick<PrismaClient, 'documentMetadata' | 'pushSentLog'>
  getClient?: () => PgmqRpcClient | null
  sendPush?: typeof sendPushNotification
  now?: () => number
  logger?: Logger
}

/** Keeps the `push:push-<notification_id>` key format so rolling deploys dedupe across workers. */
export function pushIdempotencyKey(notificationId: string | undefined, msgId: number): string {
  return notificationId ? `push:push-${notificationId}` : `push:msg-${msgId}`
}

function toChatSource(row: Omit<RawNotificationRow, 'id'>): ChatSource {
  // Many-to-one embeds arrive as an object; the untyped client infers an array.
  const channel = Array.isArray(row.channel) ? row.channel[0] : row.channel
  const message = Array.isArray(row.message) ? row.message[0] : row.message
  const messageId = row.message_id ?? null
  return {
    messageId,
    documentId: channel?.workspace_id ?? null,
    messageDeleted: messageId !== null && (!message || message.deleted_at !== null)
  }
}

async function readChatNotificationSingle(
  client: PgmqRpcClient,
  notificationId: string
): Promise<ChatSource | null> {
  const { data, error } = await client
    .from('notifications')
    .select('message_id, channel:channels(workspace_id), message:messages(deleted_at)')
    .eq('id', notificationId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  return toChatSource(data as Omit<RawNotificationRow, 'id'>)
}

function prefetchNotifications(
  client: PgmqRpcClient,
  notificationIds: readonly string[],
  logger: Logger
): Promise<Map<string, ChatSource | null> | undefined> {
  return prefetchChunkedMap<RawNotificationRow, ChatSource | null>({
    ids: notificationIds,
    filterUuid: true,
    fetchChunk: async (chunk) => {
      const { data, error } = await client
        .from('notifications')
        .select('id, message_id, channel:channels(workspace_id), message:messages(deleted_at)')
        .in('id', chunk)
      if (error) throw error
      return (data ?? []) as RawNotificationRow[]
    },
    emptyValue: () => null,
    applyRow: (map, row) => {
      map.set(row.id, toChatSource(row))
    },
    logger,
    label: 'Push batch notifications'
  })
}

function prefetchPushSubscriptions(
  client: PgmqRpcClient,
  userIds: readonly string[],
  logger: Logger
): Promise<Map<string, ActivePushSubscriptionRow[]> | undefined> {
  return prefetchChunkedMap<ActivePushSubscriptionRow, ActivePushSubscriptionRow[]>({
    ids: userIds,
    chunkSize: PUSH_SUBS_USER_CHUNK_SIZE,
    filterUuid: true,
    maxRows: POSTGREST_MAX_ROWS,
    fetchChunk: async (chunk) => {
      const { data, error } = await client
        .from('push_subscriptions')
        .select('id, user_id, push_credentials')
        .in('user_id', chunk)
        .in('platform', [...PUSH_PLATFORMS])
        .eq('is_active', true)
      if (error) throw error
      return (data ?? []) as ActivePushSubscriptionRow[]
    },
    emptyValue: () => [],
    applyRow: (byUser, row) => {
      if (row.user_id) byUser.get(row.user_id)?.push(row)
    },
    logger,
    label: 'Push batch subscriptions'
  })
}

/** Creates the worker-only push pgmq consumer with 50-message batch prefetch and zero cross-batch privacy cache. */
export function createPushPgmqConsumer(deps: PushPgmqConsumerDeps): PgmqConsumer {
  const logger = deps.logger ?? pushLogger
  const sendPush = deps.sendPush ?? sendPushNotification
  const now = deps.now ?? Date.now

  async function prepareBatch(
    messages: readonly PgmqMessage<PushQueuePayload>[],
    ctx: { getClient: () => PgmqRpcClient | null }
  ): Promise<PushBatchPrefetch> {
    const deactivatedIds = new Set<string>()
    const client = ctx.getClient()
    if (!client) return { deactivatedIds }

    const notificationIds: string[] = []
    const userIds: string[] = []
    const idempotencyKeys = new Set<string>()
    const contentChangeDocIds = new Set<string>()
    const eligible: PgmqMessage<PushQueuePayload>[] = []

    const currentNow = now()
    for (const msg of messages) {
      const { payload } = msg
      if (currentNow - Date.parse(payload.enqueued_at) > PUSH_MAX_AGE_MS) continue

      eligible.push(msg)
      idempotencyKeys.add(pushIdempotencyKey(payload.notification_id, msg.msg_id))
      if (payload.user_id) userIds.push(payload.user_id)

      if (payload.type === 'content_change') {
        if (payload.channel_id) contentChangeDocIds.add(payload.channel_id)
      } else if (payload.channel_id && payload.notification_id) {
        notificationIds.push(payload.notification_id)
      }
    }

    const keyList = [...idempotencyKeys]

    const [notifRes, subsRes, sentRes] = await Promise.allSettled([
      prefetchNotifications(client, notificationIds, logger),
      prefetchPushSubscriptions(client, userIds, logger),
      keyList.length > 0
        ? deps.prisma.pushSentLog.findMany({
            where: { idempotencyKey: { in: keyList } },
            select: { idempotencyKey: true, subscriptionCount: true }
          })
        : Promise.resolve<Array<{ idempotencyKey: string; subscriptionCount: number }>>([])
    ])

    const sentRows = settleOrWarn(sentRes, logger, 'Push batch PushSentLog prefetch failed')
    const batch: PushBatchPrefetch = {
      deactivatedIds,
      notifications: settleOrWarn(notifRes, logger, 'Push batch notifications prefetch failed'),
      subscriptionsByUser: settleOrWarn(
        subsRes,
        logger,
        'Push batch subscriptions prefetch failed'
      ),
      sentKeys: sentRows
        ? new Map(sentRows.map((row) => [row.idempotencyKey, row.subscriptionCount]))
        : undefined
    }

    // Wave 2: batch-read all referenced document metadata rows and any mismatched message_ids.
    const allDocIds = new Set<string>(contentChangeDocIds)
    if (batch.notifications) {
      for (const source of batch.notifications.values()) {
        if (source?.documentId) allDocIds.add(source.documentId)
      }
    }

    const mismatchMessageIds = new Set<string>()
    for (const { payload } of eligible) {
      if (!payload.message_id) continue
      const source = batch.notifications?.get(payload.notification_id)
      if (source?.messageDeleted) continue
      if (source?.messageId !== payload.message_id) {
        mismatchMessageIds.add(payload.message_id)
      }
    }

    const [padRes, activeMsgRes] = await Promise.allSettled([
      prefetchPadLinkMap(deps.prisma, [...allDocIds]),
      readActiveMessageIds(client, [...mismatchMessageIds])
    ])

    batch.padRows = settleOrWarn(padRes, logger, 'Push batch pad metadata prefetch failed')
    const activeMessageIds = settleOrWarn(
      activeMsgRes,
      logger,
      'Push batch active messages prefetch failed'
    )
    if (activeMessageIds) {
      batch.activeMessageIds = activeMessageIds
      batch.prefetchedMessageIds = mismatchMessageIds
    }

    return batch
  }

  async function processPushMessage(
    payload: PushQueuePayload,
    msgId: number,
    ctx: PgmqConsumerContext<PushBatchPrefetch>
  ): Promise<boolean> {
    const client = ctx.getClient()
    if (!client) return false

    // Pushes older than 6 hours are stale — skip and ack so outages don't blast old alerts.
    const ageMs = now() - Date.parse(payload.enqueued_at)
    if (ageMs > PUSH_MAX_AGE_MS) {
      logger.info(
        { msgId, ageMs, notificationId: payload.notification_id, type: payload.type },
        'Stale push message skipped'
      )
      return true
    }

    let verifiedMessageId: string | null = null
    let link: Awaited<ReturnType<typeof chatLink.forPush>>
    try {
      const notifications = ctx.batch?.notifications
      link = await chatLink.forPush(payload, {
        readSource: async () => {
          const source = notifications?.has(payload.notification_id)
            ? (notifications.get(payload.notification_id) ?? null)
            : await readChatNotificationSingle(client, payload.notification_id)
          verifiedMessageId = source?.messageId ?? null
          return source
        },
        readPadRow: (documentId) => resolvePadRow(deps.prisma, documentId, ctx)
      })
    } catch (err) {
      logger.warn(
        { err, msgId, notificationId: payload.notification_id },
        'Push link lookup failed; deferred'
      )
      return false
    }

    if (link.kind === 'leave-out') {
      logger.info(
        { msgId, notificationId: payload.notification_id },
        'Push skipped; document not openable or message deleted'
      )
      return true
    }

    if (payload.message_id && verifiedMessageId !== payload.message_id) {
      try {
        const activeMessageIds = ctx.batch?.activeMessageIds
        const isActive =
          activeMessageIds !== undefined &&
          isUuid(payload.message_id) &&
          ctx.batch?.prefetchedMessageIds?.has(payload.message_id)
            ? activeMessageIds.has(payload.message_id)
            : await readMessageActiveSingle(client, payload.message_id, ctx.batchCache)

        if (!isActive) {
          logger.info({ msgId, messageId: payload.message_id }, 'Push skipped; message deleted')
          return true
        }
      } catch (err) {
        logger.warn(
          { err, msgId, messageId: payload.message_id },
          'Push message-deleted check failed; deferred'
        )
        return false
      }
    }

    const idempotencyKey = pushIdempotencyKey(payload.notification_id, msgId)

    try {
      const sentKeys = ctx.batch?.sentKeys
      if (sentKeys !== undefined) {
        const existingCount = sentKeys.get(idempotencyKey)
        if (existingCount !== undefined) {
          logger.info(
            { msgId, idempotencyKey, subscriptionCount: existingCount },
            'Push already sent (idempotent skip)'
          )
          return true
        }
      } else {
        const existingSend = await deps.prisma.pushSentLog.findUnique({
          where: { idempotencyKey }
        })
        if (existingSend) {
          logger.info(
            { msgId, idempotencyKey, subscriptionCount: existingSend.subscriptionCount },
            'Push already sent (idempotent skip)'
          )
          return true
        }
      }

      const pushPayload: PushNotificationRequest = {
        user_id: payload.user_id,
        notification_id: payload.notification_id,
        type: payload.type,
        sender_name: payload.sender_name || undefined,
        sender_avatar: payload.sender_avatar || undefined,
        message_preview: payload.message_preview || undefined,
        action_url: link.url,
        channel_id: payload.channel_id || undefined
      }

      const prefetchedSubscriptions = ctx.batch?.subscriptionsByUser?.get(payload.user_id)
      const result = await sendPush(pushPayload, {
        supabase: client,
        ...(prefetchedSubscriptions !== undefined
          ? { subscriptions: prefetchedSubscriptions }
          : {}),
        deactivatedIds: ctx.batch?.deactivatedIds
      })

      if (!result.success) {
        logger.warn(
          { msgId, notificationId: payload.notification_id, error: result.error },
          'Push send failed; leaving in pgmq for retry'
        )
        return false
      }

      // Immediate per-message write (never deferred to end of batch) so SIGKILL or ack
      // failure mid-batch never loses at-most-once idempotency records.
      sentKeys?.set(idempotencyKey, result.sent || 0)
      await deps.prisma.pushSentLog
        .create({
          data: {
            idempotencyKey,
            userId: String(payload.user_id || 'unknown'),
            subscriptionCount: result.sent || 0
          }
        })
        .catch((recordErr: unknown) => {
          logger.warn(
            { err: recordErr, msgId, idempotencyKey },
            'Failed to record push send in idempotency log'
          )
        })

      logger.debug(
        { msgId, userId: payload.user_id, type: payload.type, sent: result.sent },
        'Push notification sent directly from pgmq'
      )
      return true
    } catch (err) {
      logger.error({ err, msgId }, 'Error processing push queue message')
      captureUnknown(err)
      return false
    }
  }

  return createPgmqConsumer<PushQueuePayload, PushBatchPrefetch>({
    label: 'push',
    logger,
    readRpc: 'consume_push_queue',
    ackRpc: 'ack_push_message',
    pollIntervalMs: POLL_INTERVAL_MS,
    batchSize: BATCH_SIZE,
    visibilityTimeout: VISIBILITY_TIMEOUT,
    concurrency: PUSH_CONCURRENCY,
    maxReadCount: PUSH_MAX_READ_COUNT,
    getClient: deps.getClient,
    prepareBatch,
    processMessage: processPushMessage
  })
}
