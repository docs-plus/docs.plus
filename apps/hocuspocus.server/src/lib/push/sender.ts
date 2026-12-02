import { createHash } from 'node:crypto'

import webpush, { type Urgency } from 'web-push'

import { config } from '../../config/env'
import type { PrismaClient } from '../../generated/prisma/client'
import type { RedisClient } from '../../types'
import type {
  PushGatewayHealth,
  PushNotificationRequest,
  PushSendResult,
  PushSubscription,
  VapidStatus
} from '../../types/push.types'
import { mapWithConcurrency } from '../concurrency'
import { pushLogger } from '../logger'
import { pushSubscriptionsDeactivatedTotal } from '../metrics'
import { readCappedBody } from '../readCappedBody'
import { getRedisClient } from '../redis'
import { isSafeUrl, resolvesToPublicAddress } from '../ssrf'
import { getServiceRoleClient } from '../supabase'

export const PUSH_VAPID_STATUS_REDIS_KEY = 'push:worker:vapid-status'
export const PUSH_VAPID_STATUS_TTL_S = 90
export const MAX_PUSH_PAYLOAD_BYTES = 3_000

let vapidStatus: VapidStatus = 'off'

export function configureVapid(vapid = config.push.vapid): VapidStatus {
  const publicKey = vapid.publicKey.trim()
  const privateKey = vapid.privateKey.trim()
  const subject = vapid.subject.trim()

  if (!publicKey && !privateKey) {
    vapidStatus = 'off'
    pushLogger.info('VAPID keys not set - push notifications off')
    return 'off'
  }

  if (!publicKey || !privateKey) {
    vapidStatus = 'invalid'
    pushLogger.error('VAPID keys incomplete - set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY')
    return 'invalid'
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey)
    vapidStatus = 'ready'
    pushLogger.info({ subject }, 'VAPID configured successfully')
    return 'ready'
  } catch (err) {
    vapidStatus = 'invalid'
    pushLogger.error({ err }, 'Failed to configure VAPID')
    return 'invalid'
  }
}

export function getVapidStatus(): VapidStatus {
  return vapidStatus
}

export function isVapidConfigured(): boolean {
  return vapidStatus === 'ready'
}

function isVapidStatus(value: string | null): value is VapidStatus {
  return value === 'ready' || value === 'off' || value === 'invalid'
}

/** Publishes worker VAPID readiness to Redis so rest-api admin health reflects the worker. */
export async function publishPushVapidStatus(
  redis: RedisClient | null = getRedisClient()
): Promise<void> {
  if (!redis) return
  try {
    await redis.set(PUSH_VAPID_STATUS_REDIS_KEY, vapidStatus, 'EX', PUSH_VAPID_STATUS_TTL_S)
  } catch (err) {
    pushLogger.warn({ err }, 'Failed to publish push VAPID status to Redis')
  }
}

/**
 * Push gateway health for Admin Delivery and worker `/health`.
 * Reads the worker's published VAPID status from Redis (falling back to local status)
 * and computes 1-hour volume directly from `PushSentLog`.
 */
export async function getPushGatewayHealth(
  prisma: Pick<PrismaClient, 'pushSentLog'>
): Promise<PushGatewayHealth> {
  const redis = getRedisClient()
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000)

  const [redisResult, sentLastHour] = await Promise.all([
    redis
      ? redis
          .get(PUSH_VAPID_STATUS_REDIS_KEY)
          .then((remote) => ({ reachable: true, remote }))
          .catch((err) => {
            pushLogger.warn({ err }, 'Failed to read push VAPID status from Redis')
            return { reachable: false, remote: null }
          })
      : Promise.resolve({ reachable: false, remote: null }),
    prisma.pushSentLog.count({
      where: { sentAt: { gte: oneHourAgo } }
    })
  ])

  const resolvedStatus: VapidStatus = isVapidStatus(redisResult.remote)
    ? redisResult.remote
    : vapidStatus

  return {
    vapid_configured: resolvedStatus === 'ready',
    vapid_status: resolvedStatus,
    vapid_subject: config.push.vapid.subject || null,
    queue_connected: redisResult.reachable,
    pending_jobs: 0,
    failed_jobs: 0,
    sent_last_hour: sentLastHour
  }
}

/** Service-role client for subscription reads/updates; throws if unconfigured. */
function getSupabaseClient() {
  const supabase = getServiceRoleClient()
  if (!supabase) {
    throw new Error('Supabase credentials not configured')
  }
  return supabase
}

type SupabaseLike = ReturnType<typeof getSupabaseClient>

type SubscriptionFailure = { id: string; last_error: string }

interface ActivePushSubscriptionRow {
  id: string
  push_credentials?: {
    endpoint?: unknown
    keys?: PushSubscription['push_credentials']['keys']
  } | null
}

// Mirrors internal.cleanup_push_subscriptions and record_push_subscription_failure (threshold 5).
const CLEANUP_FAILED_COUNT = 5
const DNS_TIMEOUT_MS = 3_000
const PUSH_FETCH_TIMEOUT_MS = 10_000
const PUSH_MAX_RESPONSE_BYTES = 4096
const MAX_PUSH_CONCURRENCY = 5

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'EPIPE',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'UND_ERR_REQ_RETRY',
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket'
])

/** Web Push endpoints must be public HTTPS URLs. */
export function isSafePushEndpoint(rawUrl: string): boolean {
  if (!isSafeUrl(rawUrl)) return false
  try {
    return new URL(rawUrl).protocol === 'https:'
  } catch {
    return false
  }
}

export type PushStatusOutcome =
  | { kind: 'sent' }
  | { kind: 'gone'; error: string }
  | { kind: 'transient'; error: string }
  | { kind: 'payload-too-large'; error: string }
  | { kind: 'strike'; error: string }

export function classifyPushStatus(status: number): PushStatusOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent' }
  if (status === 404 || status === 410) return { kind: 'gone', error: `HTTP ${status}` }
  if (status === 413) return { kind: 'payload-too-large', error: 'HTTP 413' }
  if (status === 429 || status >= 500) return { kind: 'transient', error: `HTTP ${status}` }
  return { kind: 'strike', error: `HTTP ${status}` }
}

/** RFC 8030 §5.3 urgency mapped from notification type. */
export function resolvePushUrgency(type: string): Urgency {
  if (type === 'mention' || type === 'reply') return 'high'
  if (type === 'message' || type === 'thread_message' || type === 'channel_event') return 'normal'
  return 'low'
}

/**
 * RFC 8030 §5.4 topic: max 32 chars from URL-safe base64 `[A-Za-z0-9_-]`.
 * Collapses burst notifications per (channel, type) without overwriting mentions with reactions.
 */
export function buildPushTopic(
  request: Pick<PushNotificationRequest, 'channel_id' | 'type'>
): string | undefined {
  if (!request.channel_id) return undefined
  return createHash('sha256')
    .update(`${request.channel_id}|${request.type}`)
    .digest('base64url')
    .slice(0, 32)
}

/** Truncates a string to fit within `maxBytes` UTF-8 bytes without splitting surrogate pairs. */
function truncateUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value

  const ellipsis = '…'
  const ellipsisBytes = 3
  const budget = maxBytes > ellipsisBytes ? maxBytes - ellipsisBytes : maxBytes
  let used = 0
  let i = 0

  while (i < value.length) {
    const cp = value.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const bytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    if (used + bytes > budget) break
    used += bytes
    i += step
  }

  const head = value.slice(0, i)
  return maxBytes > ellipsisBytes ? `${head}${ellipsis}` : head
}

/**
 * Serializes the push payload capped strictly at `MAX_PUSH_PAYLOAD_BYTES` (3,000 bytes UTF-8)
 * so Web Push encryption overhead stays well under RFC 8291's 4,096-byte service limit.
 */
export function buildPushPayload(
  request: PushNotificationRequest,
  maxBytes = MAX_PUSH_PAYLOAD_BYTES
): string {
  const payload: Record<string, string | undefined> = {
    notification_id: request.notification_id,
    type: request.type,
    sender_name: request.sender_name,
    sender_avatar: request.sender_avatar,
    message_preview: request.message_preview,
    action_url: request.action_url,
    channel_id: request.channel_id
  }

  let encoded = JSON.stringify(payload)
  if (Buffer.byteLength(encoded, 'utf8') <= maxBytes) return encoded

  const trimField = (key: 'message_preview' | 'sender_name' | 'action_url') => {
    for (let pass = 0; pass < 4; pass++) {
      const current = payload[key]
      const over = Buffer.byteLength(encoded, 'utf8') - maxBytes
      if (over <= 0 || !current) break
      const currentBytes = Buffer.byteLength(current, 'utf8')
      const nextBudget = Math.max(0, currentBytes - over)
      payload[key] = nextBudget > 0 ? truncateUtf8Bytes(current, nextBudget) : undefined
      encoded = JSON.stringify(payload)
    }
  }

  trimField('message_preview')
  if (Buffer.byteLength(encoded, 'utf8') <= maxBytes) return encoded

  // Huge avatar URLs (e.g. data URIs) can consume the entire budget; drop before names/links.
  if (payload.sender_avatar) {
    delete payload.sender_avatar
    encoded = JSON.stringify(payload)
    if (Buffer.byteLength(encoded, 'utf8') <= maxBytes) return encoded
  }

  trimField('sender_name')
  if (Buffer.byteLength(encoded, 'utf8') <= maxBytes) return encoded

  trimField('action_url')
  return encoded
}

/** Treats timeouts, aborts, and explicitly known transport error codes as transient (0 strikes). */
export function isNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as {
    name?: unknown
    code?: unknown
    message?: unknown
    cause?: { code?: unknown; name?: unknown }
  }
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  if (typeof err.code === 'string' && NETWORK_ERROR_CODES.has(err.code)) return true
  if (err.cause && typeof err.cause === 'object') {
    if (err.cause.name === 'TimeoutError' || err.cause.name === 'AbortError') return true
    if (typeof err.cause.code === 'string' && NETWORK_ERROR_CODES.has(err.cause.code)) return true
  }
  return err.message === 'Socket timeout'
}

function stringifyHeaders(raw: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && value !== null) headers[key] = String(value)
  }
  return headers
}

async function checkedWrite<T extends { error: unknown }>(
  label: string,
  query: PromiseLike<T>,
  context?: Record<string, unknown>
): Promise<T | null> {
  try {
    const res = await query
    if (res.error) {
      pushLogger.warn({ err: res.error, ...context }, label)
      return null
    }
    return res
  } catch (err) {
    pushLogger.warn({ err, ...context }, label)
    return null
  }
}

/**
 * Success/invalid rows share identical values so each is one `.in()` UPDATE;
 * strike failures increment atomically via `record_push_subscription_failure`.
 */
async function flushSubscriptionUpdates(
  supabase: SupabaseLike,
  successIds: string[],
  invalidIds: string[],
  strikes: SubscriptionFailure[],
  transients: SubscriptionFailure[]
): Promise<void> {
  const writes: Promise<unknown>[] = []

  if (successIds.length > 0) {
    writes.push(
      checkedWrite(
        'Failed to mark push subscriptions as used',
        supabase
          .from('push_subscriptions')
          .update({ last_used_at: new Date().toISOString(), failed_count: 0, last_error: null })
          .in('id', successIds),
        { count: successIds.length }
      )
    )
  }

  if (invalidIds.length > 0) {
    writes.push(
      checkedWrite(
        'Failed to deactivate gone push subscriptions',
        supabase
          .from('push_subscriptions')
          .update({ is_active: false, last_error: 'Subscription expired or invalid' })
          .in('id', invalidIds)
          .eq('is_active', true)
          .select('failed_count'),
        { count: invalidIds.length }
      ).then((res) => {
        if (!res) return
        // A gone row already at the strike limit was counted under failed-count.
        const rows = (res.data as { failed_count: number }[] | null)?.filter(
          (r) => r.failed_count < CLEANUP_FAILED_COUNT
        )
        if (rows?.length) {
          pushSubscriptionsDeactivatedTotal.inc({ reason: 'gone' }, rows.length)
        }
      })
    )
  }

  for (const strike of strikes) {
    writes.push(
      checkedWrite(
        'record_push_subscription_failure RPC failed',
        supabase.rpc('record_push_subscription_failure', {
          p_subscription_id: strike.id,
          p_error: strike.last_error
        }),
        { subscription_id: strike.id }
      ).then((res) => {
        if (!res) return
        const row = (Array.isArray(res.data) ? res.data[0] : res.data) as
          { deactivated?: boolean } | null | undefined
        if (row?.deactivated === true) {
          pushSubscriptionsDeactivatedTotal.inc({ reason: 'failed-count' }, 1)
        }
      })
    )
  }

  const transientGroups = new Map<string, string[]>()
  for (const t of transients) {
    const ids = transientGroups.get(t.last_error)
    if (ids) ids.push(t.id)
    else transientGroups.set(t.last_error, [t.id])
  }
  for (const [lastError, ids] of transientGroups) {
    writes.push(
      checkedWrite(
        'Failed to record transient push subscription error',
        supabase.from('push_subscriptions').update({ last_error: lastError }).in('id', ids),
        { count: ids.length }
      )
    )
  }

  await Promise.allSettled(writes)
}

export async function sendPushNotification(
  request: PushNotificationRequest
): Promise<PushSendResult> {
  if (vapidStatus !== 'ready') {
    return { success: false, sent: 0, total: 0, error: 'VAPID not configured' }
  }

  const supabase = getSupabaseClient()

  // Every PWA platform uses VAPID with the same endpoint/keys format, so web,
  // iOS, Android, and desktop all ride one query and one bounded fetch path.
  const { data: subscriptions, error: fetchError } = await supabase
    .from('push_subscriptions')
    .select('id, push_credentials')
    .eq('user_id', request.user_id)
    .in('platform', ['web', 'ios', 'android', 'desktop'])
    .eq('is_active', true)

  if (fetchError) {
    pushLogger.error(
      { err: fetchError, user_id: request.user_id },
      'Failed to fetch push subscriptions'
    )
    return { success: false, sent: 0, total: 0, error: fetchError.message }
  }

  if (!subscriptions?.length) {
    pushLogger.debug({ user_id: request.user_id }, 'No active push subscriptions')
    return { success: true, sent: 0, total: 0 }
  }

  const pushPayload = buildPushPayload(request)
  const urgency = resolvePushUrgency(request.type)
  const topic = buildPushTopic(request)

  // Send to all subscriptions, bucketing the outcome for batched/atomic DB updates.
  const successIds: string[] = []
  const invalidIds: string[] = []
  const strikes: SubscriptionFailure[] = []
  const transients: SubscriptionFailure[] = []
  let filtered = 0
  let payloadTooLarge = 0

  const results = await mapWithConcurrency(
    subscriptions as ActivePushSubscriptionRow[],
    MAX_PUSH_CONCURRENCY,
    async (sub) => {
      // The endpoint is subscriber-written, so refuse missing/malformed, non-HTTPS,
      // or private hosts. Skip the send and leave the row alone; log no endpoint detail.
      const endpoint = sub.push_credentials?.endpoint
      if (typeof endpoint !== 'string' || !isSafePushEndpoint(endpoint)) {
        filtered++
        pushLogger.warn({ subscription_id: sub.id }, 'Refused an unsafe push endpoint')
        return { success: false, id: sub.id, error: 'Unsafe endpoint' }
      }
      // A private DNS answer and a resolver blip are the same value here, so this
      // refuses one send and charges nothing.
      if (!(await resolvesToPublicAddress(endpoint, AbortSignal.timeout(DNS_TIMEOUT_MS)))) {
        pushLogger.warn(
          { subscription_id: sub.id },
          'Push endpoint did not resolve to a public address'
        )
        return { success: false, id: sub.id, error: 'Unsafe endpoint' }
      }
      try {
        const details = webpush.generateRequestDetails(
          {
            endpoint,
            keys: sub.push_credentials!.keys!
          },
          pushPayload,
          { TTL: 86400, urgency, ...(topic ? { topic } : {}) }
        )
        const controller = new AbortController()
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS)
        ])
        const response = await fetch(details.endpoint, {
          method: details.method,
          headers: stringifyHeaders(details.headers),
          body: details.body ? new Uint8Array(details.body) : undefined,
          signal,
          redirect: 'error'
        })
        await readCappedBody(response, controller, PUSH_MAX_RESPONSE_BYTES)

        const outcome = classifyPushStatus(response.status)
        if (outcome.kind === 'sent') {
          successIds.push(sub.id)
          pushLogger.debug({ subscription_id: sub.id }, 'Push sent successfully')
          return { success: true, id: sub.id }
        }

        pushLogger.warn({ subscription_id: sub.id, statusCode: response.status }, 'Push failed')
        if (outcome.kind === 'gone') {
          invalidIds.push(sub.id)
        } else if (outcome.kind === 'payload-too-large') {
          // 413 is our payload size, not a broken subscription — 0 strikes.
          payloadTooLarge++
        } else if (outcome.kind === 'transient') {
          transients.push({ id: sub.id, last_error: outcome.error })
        } else {
          strikes.push({ id: sub.id, last_error: outcome.error })
        }
        return { success: false, id: sub.id, error: outcome.error }
      } catch (err: unknown) {
        const network = isNetworkError(err)
        const message = err instanceof Error ? err.message : String(err)
        pushLogger.warn({ subscription_id: sub.id, network }, 'Push failed')
        if (network) {
          transients.push({ id: sub.id, last_error: 'Network error' })
        } else {
          strikes.push({ id: sub.id, last_error: 'Send error' })
        }
        return { success: false, id: sub.id, error: message }
      }
    }
  )

  await flushSubscriptionUpdates(supabase, successIds, invalidIds, strikes, transients)

  const successful = results.filter((r) => r.status === 'fulfilled' && r.value.success).length

  pushLogger.info(
    {
      user_id: request.user_id,
      notification_id: request.notification_id,
      sent: successful,
      total: subscriptions.length,
      gone: invalidIds.length
    },
    'Push notification batch completed'
  )

  // Filtered unsafe URLs, expired (404/410) subscriptions that were deactivated,
  // and 413 payload rejects cannot benefit from retry — treat an all-terminal batch as handled.
  const handledWithoutRetry = filtered + invalidIds.length + payloadTooLarge
  return {
    success: successful > 0 || handledWithoutRetry === subscriptions.length,
    sent: successful,
    total: subscriptions.length,
    results: results.map((r) =>
      r.status === 'fulfilled' ? r.value : { success: false, id: '', error: 'Promise rejected' }
    )
  }
}
