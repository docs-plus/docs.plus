/**
 * Pins Web Push security and status-branching rules: HTTPS-only endpoints,
 * HTTP status classification, network vs redirect errors, tri-state VAPID,
 * and the per-job concurrency cap.
 */
import { describe, expect, it } from 'bun:test'
import webpush from 'web-push'

import { mapWithConcurrency } from '../../concurrency'
import {
  type ActivePushSubscriptionRow,
  buildPushPayload,
  buildPushTopic,
  classifyPushStatus,
  configureVapid,
  createPushSender,
  getVapidStatus,
  isNetworkError,
  isSafePushEndpoint,
  isVapidConfigured,
  MAX_PUSH_PAYLOAD_BYTES,
  resolvePushUrgency
} from '../sender'

describe('isSafePushEndpoint', () => {
  it('accepts public https endpoints and rejects http or private hosts', () => {
    expect(isSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isSafePushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false)
    expect(isSafePushEndpoint('https://localhost/push')).toBe(false)
    expect(isSafePushEndpoint('https://127.0.0.1/push')).toBe(false)
    expect(isSafePushEndpoint('https://redis/push')).toBe(false)
    expect(isSafePushEndpoint('not-a-url')).toBe(false)
  })
})

describe('classifyPushStatus', () => {
  it('classifies 2xx, 404/410, 413 (0 strikes), 429/5xx, and other 4xx statuses', () => {
    expect(classifyPushStatus(201)).toEqual({ kind: 'sent' })
    expect(classifyPushStatus(200)).toEqual({ kind: 'sent' })
    expect(classifyPushStatus(404)).toEqual({ kind: 'gone', error: 'HTTP 404' })
    expect(classifyPushStatus(410)).toEqual({ kind: 'gone', error: 'HTTP 410' })
    expect(classifyPushStatus(413)).toEqual({ kind: 'payload-too-large', error: 'HTTP 413' })
    expect(classifyPushStatus(429)).toEqual({ kind: 'transient', error: 'HTTP 429' })
    expect(classifyPushStatus(500)).toEqual({ kind: 'transient', error: 'HTTP 500' })
    expect(classifyPushStatus(503)).toEqual({ kind: 'transient', error: 'HTTP 503' })
    expect(classifyPushStatus(400)).toEqual({ kind: 'strike', error: 'HTTP 400' })
    expect(classifyPushStatus(403)).toEqual({ kind: 'strike', error: 'HTTP 403' })
  })
})

describe('buildPushPayload & RFC 8030 headers', () => {
  it('caps serialized push payload at 3,000 bytes UTF-8 without splitting surrogate pairs', () => {
    const encoded = buildPushPayload({
      user_id: 'u1',
      notification_id: 'n1',
      type: 'mention',
      sender_name: 'Ada',
      sender_avatar: 'https://docs.plus/avatar.png',
      message_preview: '🎉سلام '.repeat(1200),
      action_url: '/api-docs?chatroom=c1&msg_id=m1',
      channel_id: 'c1'
    })
    expect(Buffer.byteLength(encoded, 'utf8')).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_BYTES)
    const parsed = JSON.parse(encoded) as { message_preview?: string }
    expect(parsed.message_preview).toBeDefined()
    // Valid UTF-16 (no unpaired surrogates).
    expect(parsed.message_preview).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('drops oversized sender_avatar before exceeding the 3,000-byte cap', () => {
    const encoded = buildPushPayload({
      user_id: 'u1',
      notification_id: 'n1',
      type: 'message',
      sender_name: 'Ada',
      sender_avatar: `data:image/png;base64,${'A'.repeat(4000)}`,
      message_preview: 'hello',
      action_url: '/doc',
      channel_id: 'c1'
    })
    expect(Buffer.byteLength(encoded, 'utf8')).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_BYTES)
    expect(JSON.parse(encoded).sender_avatar).toBeUndefined()
  })

  it('maps RFC 8030 urgency and builds a 32-char URL-safe base64 topic', () => {
    expect(resolvePushUrgency('mention')).toBe('high')
    expect(resolvePushUrgency('reply')).toBe('high')
    expect(resolvePushUrgency('message')).toBe('normal')
    expect(resolvePushUrgency('reaction')).toBe('low')
    expect(resolvePushUrgency('content_change')).toBe('low')

    const topic = buildPushTopic({ channel_id: 'chan-123', type: 'mention' })
    expect(topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/)
    expect(topic).toBe(buildPushTopic({ channel_id: 'chan-123', type: 'mention' }))
    expect(topic).not.toBe(buildPushTopic({ channel_id: 'chan-123', type: 'reaction' }))
    expect(buildPushTopic({ channel_id: undefined, type: 'system_alert' })).toBeUndefined()
  })
})

describe('isNetworkError', () => {
  it('treats timeouts, aborts, and coded fetch transport failures as transient', () => {
    expect(isNetworkError(new DOMException('timed out', 'TimeoutError'))).toBe(true)
    expect(isNetworkError(new DOMException('aborted', 'AbortError'))).toBe(true)
    expect(isNetworkError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(true)
    expect(
      isNetworkError(new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))
    ).toBe(true)
    expect(isNetworkError({ message: 'Socket timeout' })).toBe(true)
  })

  it('does not treat redirects, unknown TypeError causes, or bad encryption keys as transient network errors', () => {
    expect(isNetworkError(new TypeError('Unexpected redirect'))).toBe(false)
    expect(isNetworkError(new TypeError('bad url', { cause: { code: 'ERR_INVALID_URL' } }))).toBe(
      false
    )
    expect(isNetworkError(new TypeError('closed', { cause: { code: 'ConnectionClosed' } }))).toBe(
      true
    )
    expect(isNetworkError(new Error('The subscription p256dh value should be 65 bytes long'))).toBe(
      false
    )
    expect(isNetworkError(null)).toBe(false)
  })
})

describe('configureVapid (tri-state)', () => {
  it('returns off when both keys are blank', () => {
    const status = configureVapid({
      publicKey: '',
      privateKey: '   ',
      subject: 'mailto:support@docs.plus'
    })
    expect(status).toBe('off')
    expect(getVapidStatus()).toBe('off')
    expect(isVapidConfigured()).toBe(false)
  })

  it('returns invalid when only one key is set or keys are malformed', () => {
    expect(
      configureVapid({
        publicKey: 'only-public',
        privateKey: '',
        subject: 'mailto:support@docs.plus'
      })
    ).toBe('invalid')
    expect(getVapidStatus()).toBe('invalid')
    expect(isVapidConfigured()).toBe(false)

    expect(
      configureVapid({
        publicKey: 'not-a-valid-key',
        privateKey: 'not-a-valid-key',
        subject: 'mailto:support@docs.plus'
      })
    ).toBe('invalid')
    expect(getVapidStatus()).toBe('invalid')
  })

  it('returns ready when given a valid VAPID key pair', () => {
    const keys = webpush.generateVAPIDKeys()
    const status = configureVapid({
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject: 'mailto:support@docs.plus'
    })
    expect(status).toBe('ready')
    expect(getVapidStatus()).toBe('ready')
    expect(isVapidConfigured()).toBe(true)

    // Restore clean off state for subsequent tests.
    configureVapid({ publicKey: '', privateKey: '', subject: 'mailto:support@docs.plus' })
  })
})

describe('mapWithConcurrency', () => {
  it('caps in-flight tasks at the concurrency limit and preserves order', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const items = Array.from({ length: 12 }, (_, i) => i)

    const results = await mapWithConcurrency(items, 5, async (item) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Bun.sleep(10)
      inFlight--
      return item * 2
    })

    expect(maxInFlight).toBeLessThanOrEqual(5)
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : -1))).toEqual(
      items.map((i) => i * 2)
    )
  })
})

describe('createPushSender end-to-end delivery, flush batching & deactivatedIds reuse', () => {
  const makeSub = (id: string, endpoint: string): ActivePushSubscriptionRow => ({
    id,
    user_id: 'user-1',
    push_credentials: {
      endpoint,
      keys: { p256dh: 'p256-key', auth: 'auth-key' }
    }
  })

  const makeFakeSupabase = () => {
    const updates: Array<{ table: string; patch: Record<string, unknown>; ids: string[] }> = []
    const rpcs: Array<{ fn: string; params: Record<string, unknown> }> = []

    const supabase = {
      from: (table: string) => ({
        update: (patch: Record<string, unknown>) => {
          let ids: string[] = []
          const builder = {
            in: (_col: string, vals: string[]) => {
              ids = vals
              return builder
            },
            eq: () => builder,
            select: async () => {
              updates.push({ table, patch, ids })
              return { data: ids.map(() => ({ failed_count: 0 })), error: null }
            },
            then: (resolve: (val: { data: null; error: null }) => void) => {
              updates.push({ table, patch, ids })
              return Promise.resolve({ data: null, error: null }).then(resolve)
            }
          }
          return builder
        }
      }),
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcs.push({ fn, params })
        return { data: [{ deactivated: false }], error: null }
      }
    }
    return {
      supabase: supabase as unknown as NonNullable<
        Parameters<ReturnType<typeof createPushSender>>[1]
      >['supabase'],
      updates,
      rpcs
    }
  }

  const baseReq = {
    user_id: 'user-1',
    notification_id: 'notif-1',
    type: 'mention',
    sender_name: 'Ada',
    message_preview: 'Hello!',
    action_url: '/api-docs?chatroom=c1',
    channel_id: 'c1'
  }

  const stubGenerateRequestDetails = ((sub: { endpoint: string }, payload: string) => ({
    endpoint: sub.endpoint,
    method: 'POST',
    headers: { TTL: '86400' },
    body: Buffer.from(payload)
  })) as unknown as NonNullable<Parameters<typeof createPushSender>[0]>['generateRequestDetails']

  it('buckets 2xx, 404/410, 413, 429/5xx, 403 strike, network, and SSRF endpoints accurately', async () => {
    const { supabase, updates, rpcs } = makeFakeSupabase()
    const fetchedEndpoints: string[] = []
    const deactivatedIds = new Set<string>()

    const send = createPushSender({
      getVapidStatus: () => 'ready',
      checkPublicAddress: async (url) => !url.includes('rebind.example.com'),
      generateRequestDetails: stubGenerateRequestDetails,
      fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        fetchedEndpoints.push(url)
        if (url.includes('/ok')) return new Response('', { status: 201 })
        if (url.includes('/gone')) return new Response('', { status: 410 })
        if (url.includes('/big')) return new Response('', { status: 413 })
        if (url.includes('/rate')) return new Response('', { status: 429 })
        if (url.includes('/bad')) return new Response('', { status: 403 })
        if (url.includes('/net')) {
          throw Object.assign(new Error('reset'), { code: 'ECONNRESET' })
        }
        return new Response('', { status: 500 })
      }) as typeof fetch
    })

    const subs: ActivePushSubscriptionRow[] = [
      makeSub('s-ok', 'https://fcm.googleapis.com/ok'),
      makeSub('s-gone', 'https://fcm.googleapis.com/gone'),
      makeSub('s-big', 'https://fcm.googleapis.com/big'),
      makeSub('s-rate', 'https://fcm.googleapis.com/rate'),
      makeSub('s-bad', 'https://fcm.googleapis.com/bad'),
      makeSub('s-net', 'https://fcm.googleapis.com/net'),
      makeSub('s-http', 'http://fcm.googleapis.com/unsafe'),
      makeSub('s-ssrf', 'https://rebind.example.com/private')
    ]

    const result = await send(baseReq, { supabase, subscriptions: subs, deactivatedIds })
    expect(result.success).toBe(true)
    expect(result.sent).toBe(1)
    expect(result.total).toBe(8)
    // Unsafe HTTP and DNS-blocked endpoints never hit fetch.
    expect(fetchedEndpoints).not.toContain('http://fcm.googleapis.com/unsafe')
    expect(fetchedEndpoints).not.toContain('https://rebind.example.com/private')

    // Gone subscription recorded in batch-shared `deactivatedIds` and batched UPDATE.
    expect(deactivatedIds.has('s-gone')).toBe(true)
    expect(updates.find((u) => u.patch.failed_count === 0)?.ids).toEqual(['s-ok'])
    expect(updates.find((u) => u.patch.is_active === false)?.ids).toEqual(['s-gone'])
    expect(updates.find((u) => u.patch.last_error === 'HTTP 429')?.ids).toEqual(['s-rate'])
    expect(updates.find((u) => u.patch.last_error === 'Network error')?.ids).toEqual(['s-net'])
    // 403 gets a strike RPC; 413 payload-too-large gets 0 strikes.
    expect(rpcs).toEqual([
      {
        fn: 'record_push_subscription_failure',
        params: { p_subscription_id: 's-bad', p_error: 'HTTP 403' }
      }
    ])

    // Sibling message in the same batch skips `s-gone` without calling fetch again!
    fetchedEndpoints.length = 0
    const siblingRes = await send(
      { ...baseReq, notification_id: 'notif-2' },
      {
        supabase,
        subscriptions: [makeSub('s-gone', 'https://fcm.googleapis.com/gone')],
        deactivatedIds
      }
    )
    expect(siblingRes).toEqual({ success: true, sent: 0, total: 0 })
    expect(fetchedEndpoints).toEqual([])
  })

  it('treats all-terminal batches (404/410 + 413 + unsafe) as handled without retry, and transient-only as retryable', async () => {
    const { supabase } = makeFakeSupabase()
    const send = createPushSender({
      getVapidStatus: () => 'ready',
      checkPublicAddress: async () => true,
      generateRequestDetails: stubGenerateRequestDetails,
      fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input)
        if (url.includes('/gone')) return new Response('', { status: 404 })
        if (url.includes('/big')) return new Response('', { status: 413 })
        return new Response('', { status: 503 })
      }) as typeof fetch
    })

    const terminalRes = await send(baseReq, {
      supabase,
      subscriptions: [
        makeSub('s-1', 'https://fcm.googleapis.com/gone'),
        makeSub('s-2', 'https://fcm.googleapis.com/big'),
        makeSub('s-3', 'https://127.0.0.1/private')
      ]
    })
    expect(terminalRes.success).toBe(true)
    expect(terminalRes.sent).toBe(0)

    const transientRes = await send(baseReq, {
      supabase,
      subscriptions: [makeSub('s-4', 'https://fcm.googleapis.com/503')]
    })
    expect(transientRes.success).toBe(false)
    expect(transientRes.sent).toBe(0)
  })
})
