/**
 * Pins Web Push security and status-branching rules: HTTPS-only endpoints,
 * HTTP status classification, network vs redirect errors, tri-state VAPID,
 * and the per-job concurrency cap.
 */
import { describe, expect, it } from 'bun:test'
import webpush from 'web-push'

import { mapWithConcurrency } from '../../concurrency'
import {
  buildPushPayload,
  buildPushTopic,
  classifyPushStatus,
  configureVapid,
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
