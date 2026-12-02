/**
 * Pins the controller order: signature, then per-recipient `(svixId, email)` claim,
 * then the bounce write. A key claimed for an unsigned request would let a forger
 * block a real event, and a partial failure on a multi-recipient payload must never
 * duplicate already-recorded recipients on Svix retry.
 */
import { beforeEach, describe, expect, test } from 'bun:test'
import type { Hono } from 'hono'
import type { Logger } from 'pino'

import type { EmailBounceEvent } from '../../../../types/email.types'
import type { RedisClient } from '../../../../types/redis.types'
import { createRouter } from '../../http/router'
import {
  createWebhookDedupe,
  type DedupeClaim,
  DONE_TTL_SECONDS,
  type WebhookDedupe
} from '../../infra/webhookDedupe'

const SECRET = `whsec_${Buffer.from('webhook-routes-test-secret-32-bytes!').toString('base64')}`
const SVIX_ID = 'msg_webhookRoutesTest1'

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => silentLogger
} as unknown as Logger

const makeBounceBody = (emails: string[]) =>
  JSON.stringify({
    type: 'email.bounced',
    data: {
      to: emails,
      bounce: { type: 'Permanent', subType: 'General' }
    }
  })

const bounceBody = makeBounceBody(['gone@example.test'])

// The published vector in verifySignature.test.ts pins the crypto. This signer only
// has to sign "now", because the controller checks the timestamp against the clock.
const sign = async (id: string, timestamp: string, body: string): Promise<string> => {
  const key = await crypto.subtle.importKey(
    'raw',
    Buffer.from(SECRET.slice('whsec_'.length), 'base64'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`)
  )
  return `v1,${Buffer.from(mac).toString('base64')}`
}

// The Redis-backed dedupe's three states, in memory, keyed per `(svixId, email)`.
const memoryDedupe = () => {
  const keys = new Map<string, 'pending' | 'done'>()
  const claims: Array<{ svixId: string; email: string }> = []
  const key = (svixId: string, email: string) => `${svixId}::${email.trim().toLowerCase()}`
  const dedupe: WebhookDedupe = {
    async claim(svixId, email): Promise<DedupeClaim> {
      claims.push({ svixId, email })
      const k = key(svixId, email)
      const state = keys.get(k)
      if (state) return state
      keys.set(k, 'pending')
      return 'claimed'
    },
    async markDone(svixId, email) {
      keys.set(key(svixId, email), 'done')
    },
    async release(svixId, email) {
      keys.delete(key(svixId, email))
    }
  }
  return { dedupe, claims }
}

describe('POST /resend', () => {
  let router: Hono
  let bounces: EmailBounceEvent[]
  let claims: Array<{ svixId: string; email: string }>
  let failOnEmail: string | null

  beforeEach(() => {
    bounces = []
    failOnEmail = null
    const memory = memoryDedupe()
    claims = memory.claims
    router = createRouter({
      webhookSecret: SECRET,
      namespaceTag: null,
      dedupe: memory.dedupe,
      recordEmailBounce: async (event) => {
        if (failOnEmail && event.email === failOnEmail) {
          throw new Error('simulated transient DB error')
        }
        bounces.push(event)
      },
      logger: silentLogger
    })
  })

  const deliver = async (body = bounceBody, signature?: string) => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    return router.request('/resend', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'svix-id': SVIX_ID,
        'svix-timestamp': timestamp,
        'svix-signature': signature ?? (await sign(SVIX_ID, timestamp, body))
      },
      body
    })
  }

  test('a bad signature gets 401, records no bounce and claims no key', async () => {
    const forged = await sign(SVIX_ID, '1', bounceBody)
    const res = await deliver(bounceBody, forged)

    expect(res.status).toBe(401)
    expect(bounces).toHaveLength(0)
    expect(claims).toHaveLength(0)
  })

  test('a signed bounce records one bounce', async () => {
    const res = await deliver()

    expect(res.status).toBe(200)
    expect(bounces).toEqual([
      { email: 'gone@example.test', bounce_type: 'hard', provider: 'resend', reason: 'General' }
    ])
  })

  test('a replay of the same (svix-id, email) answers 200 and records nothing more', async () => {
    await deliver()
    const replay = await deliver()

    expect(replay.status).toBe(200)
    expect(bounces).toHaveLength(1)
  })

  test('partial multi-recipient failure releases only the failed email so retry does not duplicate the first', async () => {
    const multiBody = makeBounceBody(['first@example.test', 'second@example.test'])
    failOnEmail = 'second@example.test'

    const firstAttempt = await deliver(multiBody)
    expect(firstAttempt.status).toBe(500)
    expect(bounces.map((b) => b.email)).toEqual(['first@example.test'])

    failOnEmail = null
    const retry = await deliver(multiBody)
    expect(retry.status).toBe(200)
    expect(bounces.map((b) => b.email)).toEqual(['first@example.test', 'second@example.test'])
  })

  test('createWebhookDedupe marks done with 36 h TTL (129_600 s) keyed per (svixId, email) without raw address in key', async () => {
    expect(DONE_TTL_SECONDS).toBe(129_600)
    const setCalls: Array<{ key: string; value: string; ttl: number }> = []
    const store = new Map<string, string>()
    const fakeRedis = {
      set: async (key: string, value: string, _ex: string, ttl: number, nx?: string) => {
        setCalls.push({ key, value, ttl })
        if (nx === 'NX' && store.has(key)) return null
        store.set(key, value)
        return 'OK'
      },
      get: async (key: string) => store.get(key) ?? null,
      del: async (key: string) => {
        store.delete(key)
        return 1
      }
    } as unknown as RedisClient

    const dedupe = createWebhookDedupe(fakeRedis)
    expect(await dedupe.claim(SVIX_ID, 'Alice@Example.test')).toBe('claimed')
    await dedupe.markDone(SVIX_ID, 'Alice@Example.test')

    // Case-insensitive match hits `done`, while a second recipient under the same svixId claims cleanly.
    expect(await dedupe.claim(SVIX_ID, 'alice@example.test')).toBe('done')
    expect(await dedupe.claim(SVIX_ID, 'bob@example.test')).toBe('claimed')

    const doneWrite = setCalls.find((c) => c.value === 'done')
    expect(doneWrite?.ttl).toBe(129_600)
    expect(doneWrite?.key).toContain(SVIX_ID)
    expect(doneWrite?.key).not.toContain('alice@example.test')
  })
})
