/**
 * Direct pgmq -> Web Push consumer (no BullMQ hop).
 * Poll/ack/metrics/lifecycle live in createPgmqConsumer; this module owns
 * stale-skip, pad link lookup, PushSentLog idempotency, and direct dispatch.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

import type { PushNotificationRequest } from '../../types/push.types'
import { chatLink, type ChatSource } from '../chatLink'
import { captureUnknown } from '../instrument'
import { pushLogger } from '../logger'
import { type PadLinkRow, readPadLinkRows } from '../padLink'
import { createPgmqConsumer, isMessageActive, type PgmqConsumerContext } from '../pgmqConsumer'
import { prisma } from '../prisma'
import { sendPushNotification } from './sender'

const POLL_INTERVAL_MS = 2000
const BATCH_SIZE = 50
const VISIBILITY_TIMEOUT = 30 // Seconds before message becomes visible again
const PUSH_CONCURRENCY = 5
const PUSH_MAX_READ_COUNT = 3
const PUSH_MAX_AGE_MS = 6 * 60 * 60 * 1000

interface PushQueuePayload {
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

const PAD_ROW_CACHE_TTL_MS = 5_000
const PAD_ROW_CACHE_MAX = 500

/**
 * Short 5 s LRU sharing Prisma lookups across fan-out rows in a burst.
 * Evicts oldest entries rather than clearing all, and never retains `null` or errors.
 */
const padRowCache = new Map<string, { row: Promise<PadLinkRow | null>; expiresAt: number }>()

function readPadRow(documentId: string): Promise<PadLinkRow | null> {
  const now = Date.now()
  const hit = padRowCache.get(documentId)
  if (hit) {
    if (hit.expiresAt > now) {
      // Refresh recency for true LRU eviction order.
      padRowCache.delete(documentId)
      padRowCache.set(documentId, hit)
      return hit.row
    }
    padRowCache.delete(documentId)
  }

  while (padRowCache.size >= PAD_ROW_CACHE_MAX) {
    const oldest = padRowCache.keys().next().value
    if (oldest === undefined) break
    padRowCache.delete(oldest)
  }

  const row = readPadLinkRows(prisma, [documentId]).then((rows) => rows[0] ?? null)
  // Never cache null (missing/newly created rows) or rejections for the TTL.
  row.then(
    (value) => {
      if (value === null && padRowCache.get(documentId)?.row === row) {
        padRowCache.delete(documentId)
      }
    },
    () => {
      if (padRowCache.get(documentId)?.row === row) {
        padRowCache.delete(documentId)
      }
    }
  )
  padRowCache.set(documentId, { row, expiresAt: now + PAD_ROW_CACHE_TTL_MS })
  return row
}

async function readChatNotification(
  client: SupabaseClient,
  notificationId: string
): Promise<ChatSource | null> {
  const { data, error } = await client
    .from('notifications')
    .select('message_id, channel:channels(workspace_id), message:messages(deleted_at)')
    .eq('id', notificationId)
    .maybeSingle()
  if (error) throw error
  if (!data) return null
  // Many-to-one embeds arrive as an object; the untyped client infers an array.
  const channel = Array.isArray(data.channel) ? data.channel[0] : data.channel
  const message = Array.isArray(data.message) ? data.message[0] : data.message
  const messageId = data.message_id ?? null
  return {
    messageId,
    documentId: channel?.workspace_id ?? null,
    messageDeleted: messageId !== null && (!message || message.deleted_at !== null)
  }
}

/** Keeps the `push:push-<notification_id>` key format so rolling deploys dedupe across workers. */
export function pushIdempotencyKey(notificationId: string | undefined, msgId: number): string {
  return notificationId ? `push:push-${notificationId}` : `push:msg-${msgId}`
}

async function processPushMessage(
  payload: PushQueuePayload,
  msgId: number,
  ctx: PgmqConsumerContext
): Promise<boolean> {
  const client = ctx.getClient()
  if (!client) return false

  // Pushes older than 6 hours are stale — skip and ack so outages don't blast old alerts.
  const ageMs = Date.now() - Date.parse(payload.enqueued_at)
  if (ageMs > PUSH_MAX_AGE_MS) {
    pushLogger.info(
      { msgId, ageMs, notificationId: payload.notification_id, type: payload.type },
      'Stale push message skipped'
    )
    return true
  }

  let verifiedMessageId: string | null = null
  let link: Awaited<ReturnType<typeof chatLink.forPush>>
  try {
    link = await chatLink.forPush(payload, {
      readSource: async () => {
        const source = await readChatNotification(client, payload.notification_id)
        verifiedMessageId = source?.messageId ?? null
        return source
      },
      readPadRow
    })
  } catch (err) {
    pushLogger.warn(
      { err, msgId, notificationId: payload.notification_id },
      'Push link lookup failed; deferred'
    )
    return false
  }

  if (link.kind === 'leave-out') {
    pushLogger.info(
      { msgId, notificationId: payload.notification_id },
      'Push skipped; document not openable or message deleted'
    )
    return true
  }

  if (payload.message_id && verifiedMessageId !== payload.message_id) {
    try {
      if (!(await isMessageActive(client, payload.message_id, ctx.batchCache))) {
        pushLogger.info({ msgId, messageId: payload.message_id }, 'Push skipped; message deleted')
        return true
      }
    } catch (err) {
      pushLogger.warn(
        { err, msgId, messageId: payload.message_id },
        'Push message-deleted check failed; deferred'
      )
      return false
    }
  }

  const idempotencyKey = pushIdempotencyKey(payload.notification_id, msgId)

  try {
    const existingSend = await prisma.pushSentLog.findUnique({
      where: { idempotencyKey }
    })

    if (existingSend) {
      pushLogger.info(
        { msgId, idempotencyKey, subscriptionCount: existingSend.subscriptionCount },
        'Push already sent (idempotent skip)'
      )
      return true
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

    const result = await sendPushNotification(pushPayload)

    if (!result.success) {
      pushLogger.warn(
        { msgId, notificationId: payload.notification_id, error: result.error },
        'Push send failed; leaving in pgmq for retry'
      )
      return false
    }

    await prisma.pushSentLog
      .create({
        data: {
          idempotencyKey,
          userId: String(payload.user_id || 'unknown'),
          subscriptionCount: result.sent || 0
        }
      })
      .catch((recordErr: unknown) => {
        pushLogger.warn(
          { err: recordErr, msgId, idempotencyKey },
          'Failed to record push send in idempotency log'
        )
      })

    pushLogger.debug(
      { msgId, userId: payload.user_id, type: payload.type, sent: result.sent },
      'Push notification sent directly from pgmq'
    )
    return true
  } catch (err) {
    pushLogger.error({ err, msgId }, 'Error processing push queue message')
    captureUnknown(err)
    return false
  }
}

const consumer = createPgmqConsumer<PushQueuePayload>({
  label: 'push',
  logger: pushLogger,
  readRpc: 'consume_push_queue',
  ackRpc: 'ack_push_message',
  pollIntervalMs: POLL_INTERVAL_MS,
  batchSize: BATCH_SIZE,
  visibilityTimeout: VISIBILITY_TIMEOUT,
  concurrency: PUSH_CONCURRENCY,
  maxReadCount: PUSH_MAX_READ_COUNT,
  processMessage: processPushMessage
})

/** Call this only from hocuspocus-worker, NOT from rest-api. */
export function startPushQueueConsumer(): boolean {
  return consumer.start()
}

export function stopPushQueueConsumer(): Promise<void> {
  return consumer.stop()
}

export function getPushQueueConsumerHealth() {
  return consumer.getHealth()
}
