import { createHash } from 'node:crypto'

import { trustedAvatarUrl } from '@docs.plus/pad-url'
import type { SupabaseClient } from '@supabase/supabase-js'
import webpush, { type Urgency } from 'web-push'

import { config } from '../../config/env'
import type {
  PushNotificationRequest,
  PushSendResult,
  PushSubscription,
  VapidStatus
} from '../../types/push.types'
import { mapWithConcurrency } from '../concurrency'
import { pushLogger } from '../logger'
import { pushSubscriptionsDeactivatedTotal } from '../metrics/worker'
import { readCappedBody } from '../readCappedBody'
import { createPublicAddressResolver, isSafeUrl, type PublicAddressResolver } from '../ssrf'
import { getServiceRoleClient } from '../supabase'

export const MAX_PUSH_PAYLOAD_BYTES = 3_000

/** Platforms using VAPID encrypted Web Push delivery (shared with `push/pgmqConsumer`). */
export const PUSH_PLATFORMS = ['web', 'ios', 'android', 'desktop'] as const

const PUSH_DNS_CACHE_TTL_MS = 30_000
const PUSH_DNS_CACHE_MAX_ENTRIES = 500

// Worker-only 30 s positive-only DNS cache: push endpoints are strictly HTTPS (TLS + SNI),
// `redirect: 'error'`, blind encrypted RFC 8291 POSTs hitting ~4-6 gateway hosts across bursts.
const pushDnsResolver = createPublicAddressResolver({
  ttlMs: PUSH_DNS_CACHE_TTL_MS,
  maxEntries: PUSH_DNS_CACHE_MAX_ENTRIES
})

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

/** Service-role client for subscription reads/updates; throws if unconfigured. */
function getSupabaseClient() {
  const supabase = getServiceRoleClient()
  if (!supabase) {
    throw new Error('Supabase credentials not configured')
  }
  return supabase
}

type SupabaseLike = Pick<SupabaseClient, 'from' | 'rpc'>

type SubscriptionFailure = { id: string; last_error: string }

export interface ActivePushSubscriptionRow {
  id: string
  user_id?: string
  push_credentials?: {
    endpoint?: unknown
    keys?: PushSubscription['push_credentials']['keys']
  } | null
}

export interface SendPushOptions {
  supabase?: SupabaseLike
  /** Prefetched active subscriptions for `request.user_id` from `push/pgmqConsumer`. */
  subscriptions?: readonly ActivePushSubscriptionRow[]
  /** Batch-shared set updated on 404/410 so sibling messages skip dead rows immediately. */
  deactivatedIds?: Set<string>
}

export interface PushSenderDeps {
  checkPublicAddress?: PublicAddressResolver
  fetchImpl?: typeof fetch
  generateRequestDetails?: typeof webpush.generateRequestDetails
  getVapidStatus?: () => VapidStatus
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
  maxBytes = MAX_PUSH_PAYLOAD_BYTES,
  allowedStorageOrigin = config.supabase.url
): string {
  const payload: Record<string, string | undefined> = {
    notification_id: request.notification_id,
    type: request.type,
    sender_name: request.sender_name,
    sender_avatar: trustedAvatarUrl(request.sender_avatar, allowedStorageOrigin) ?? undefined,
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

  // Long avatar URLs can consume the payload budget; drop before names/links.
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

function isTransportErrorLike(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const err = value as { name?: unknown; code?: unknown }
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  return typeof err.code === 'string' && NETWORK_ERROR_CODES.has(err.code)
}

/** Treats timeouts, aborts, and explicitly known transport error codes as transient (0 strikes). */
export function isNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { message?: unknown; cause?: unknown }
  return (
    isTransportErrorLike(err) || isTransportErrorLike(err.cause) || err.message === 'Socket timeout'
  )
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
  transients: SubscriptionFailure[],
  deactivatedIds?: Set<string>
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
          deactivatedIds?.add(strike.id)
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

type DeliveryOutcome =
  | { kind: 'sent'; id: string }
  | { kind: 'gone'; id: string; error: string }
  | { kind: 'payload-too-large'; id: string; error: string }
  | { kind: 'transient'; id: string; lastError: string; error: string }
  | { kind: 'strike'; id: string; lastError: string; error: string }
  | { kind: 'filtered'; id: string; error: string }
  | { kind: 'dns-blocked'; id: string; error: string }

export function createPushSender(
  deps: PushSenderDeps = {}
): (request: PushNotificationRequest, options?: SendPushOptions) => Promise<PushSendResult> {
  const checkPublicAddress = deps.checkPublicAddress ?? pushDnsResolver
  const fetchImpl = deps.fetchImpl ?? fetch
  const generateRequestDetails =
    deps.generateRequestDetails ?? webpush.generateRequestDetails.bind(webpush)
  const readVapidStatus = deps.getVapidStatus ?? getVapidStatus

  return async (
    request: PushNotificationRequest,
    options?: SendPushOptions
  ): Promise<PushSendResult> => {
    if (readVapidStatus() !== 'ready') {
      return { success: false, sent: 0, total: 0, error: 'VAPID not configured' }
    }

    let rawSubscriptions: readonly ActivePushSubscriptionRow[]
    let resolvedSupabase: SupabaseLike | undefined = options?.supabase

    if (options?.subscriptions !== undefined) {
      rawSubscriptions = options.subscriptions
    } else {
      const supabase = resolvedSupabase ?? getSupabaseClient()
      resolvedSupabase = supabase

      // Every PWA platform uses VAPID with the same endpoint/keys format, so web,
      // iOS, Android, and desktop all ride one query and one bounded fetch path.
      const { data: subscriptions, error: fetchError } = await supabase
        .from('push_subscriptions')
        .select('id, push_credentials')
        .eq('user_id', request.user_id)
        .in('platform', [...PUSH_PLATFORMS])
        .eq('is_active', true)

      if (fetchError) {
        pushLogger.error(
          { err: fetchError, user_id: request.user_id },
          'Failed to fetch push subscriptions'
        )
        return { success: false, sent: 0, total: 0, error: fetchError.message }
      }
      rawSubscriptions = (subscriptions ?? []) as ActivePushSubscriptionRow[]
    }

    const deactivatedIds = options?.deactivatedIds
    const subscriptions = deactivatedIds?.size
      ? rawSubscriptions.filter((sub) => !deactivatedIds.has(sub.id))
      : rawSubscriptions

    if (!subscriptions.length) {
      pushLogger.debug({ user_id: request.user_id }, 'No active push subscriptions')
      return { success: true, sent: 0, total: 0 }
    }

    const pushPayload = buildPushPayload(request)
    const urgency = resolvePushUrgency(request.type)
    const topic = buildPushTopic(request)

    const results = await mapWithConcurrency(
      subscriptions,
      MAX_PUSH_CONCURRENCY,
      async (sub): Promise<DeliveryOutcome> => {
        // The endpoint is subscriber-written, so refuse missing/malformed, non-HTTPS,
        // or private hosts. Skip the send and leave the row alone; log no endpoint detail.
        const endpoint = sub.push_credentials?.endpoint
        if (typeof endpoint !== 'string' || !isSafePushEndpoint(endpoint)) {
          pushLogger.warn({ subscription_id: sub.id }, 'Refused an unsafe push endpoint')
          return { kind: 'filtered', id: sub.id, error: 'Unsafe endpoint' }
        }
        const keys = sub.push_credentials?.keys
        if (
          !keys ||
          typeof keys.p256dh !== 'string' ||
          !keys.p256dh ||
          typeof keys.auth !== 'string' ||
          !keys.auth
        ) {
          pushLogger.warn({ subscription_id: sub.id }, 'Missing push encryption keys')
          return {
            kind: 'strike',
            id: sub.id,
            lastError: 'Send error',
            error: 'Missing encryption keys'
          }
        }
        // A private DNS answer and a resolver blip are the same value here, so this
        // refuses one send and charges nothing.
        if (!(await checkPublicAddress(endpoint, AbortSignal.timeout(DNS_TIMEOUT_MS)))) {
          pushLogger.warn(
            { subscription_id: sub.id },
            'Push endpoint did not resolve to a public address'
          )
          return { kind: 'dns-blocked', id: sub.id, error: 'Unsafe endpoint' }
        }
        try {
          const details = generateRequestDetails(
            { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } },
            pushPayload,
            { TTL: 86400, urgency, ...(topic ? { topic } : {}) }
          )
          const controller = new AbortController()
          const signal = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(PUSH_FETCH_TIMEOUT_MS)
          ])
          const response = await fetchImpl(details.endpoint, {
            method: details.method,
            headers: stringifyHeaders(details.headers),
            body: details.body ? new Uint8Array(details.body) : undefined,
            signal,
            redirect: 'error'
          })
          await readCappedBody(response, controller, PUSH_MAX_RESPONSE_BYTES)

          const outcome = classifyPushStatus(response.status)
          if (outcome.kind === 'sent') {
            pushLogger.debug({ subscription_id: sub.id }, 'Push sent successfully')
            return { kind: 'sent', id: sub.id }
          }

          pushLogger.warn({ subscription_id: sub.id, statusCode: response.status }, 'Push failed')
          if (outcome.kind === 'gone') {
            return { kind: 'gone', id: sub.id, error: outcome.error }
          }
          if (outcome.kind === 'payload-too-large') {
            // 413 is our payload size, not a broken subscription — 0 strikes.
            return { kind: 'payload-too-large', id: sub.id, error: outcome.error }
          }
          if (outcome.kind === 'transient') {
            return { kind: 'transient', id: sub.id, lastError: outcome.error, error: outcome.error }
          }
          return { kind: 'strike', id: sub.id, lastError: outcome.error, error: outcome.error }
        } catch (err: unknown) {
          const network = isNetworkError(err)
          const message = err instanceof Error ? err.message : String(err)
          pushLogger.warn({ subscription_id: sub.id, network }, 'Push failed')
          return network
            ? { kind: 'transient', id: sub.id, lastError: 'Network error', error: message }
            : { kind: 'strike', id: sub.id, lastError: 'Send error', error: message }
        }
      }
    )

    // Bucket outcomes in one pass for batched/atomic DB updates.
    const successIds: string[] = []
    const invalidIds: string[] = []
    const strikes: SubscriptionFailure[] = []
    const transients: SubscriptionFailure[] = []
    let filtered = 0
    let payloadTooLarge = 0
    const itemResults: Array<{ success: boolean; id: string; error?: string }> = []

    for (const settled of results) {
      if (settled.status !== 'fulfilled') {
        itemResults.push({ success: false, id: '', error: 'Promise rejected' })
        continue
      }
      const outcome = settled.value
      switch (outcome.kind) {
        case 'sent':
          successIds.push(outcome.id)
          itemResults.push({ success: true, id: outcome.id })
          break
        case 'gone':
          invalidIds.push(outcome.id)
          deactivatedIds?.add(outcome.id)
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
        case 'payload-too-large':
          payloadTooLarge++
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
        case 'transient':
          transients.push({ id: outcome.id, last_error: outcome.lastError })
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
        case 'strike':
          strikes.push({ id: outcome.id, last_error: outcome.lastError })
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
        case 'filtered':
          filtered++
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
        case 'dns-blocked':
          itemResults.push({ success: false, id: outcome.id, error: outcome.error })
          break
      }
    }

    if (
      successIds.length > 0 ||
      invalidIds.length > 0 ||
      strikes.length > 0 ||
      transients.length > 0
    ) {
      const supabase = resolvedSupabase ?? getSupabaseClient()
      await flushSubscriptionUpdates(
        supabase,
        successIds,
        invalidIds,
        strikes,
        transients,
        deactivatedIds
      )
    }

    const successful = successIds.length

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
      results: itemResults
    }
  }
}

export const sendPushNotification = createPushSender()
