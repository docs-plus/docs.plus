/**
 * Pins #445 and #860: mail link scanners open every link, so GET never writes.
 * Only POST runs `apply_unsubscribe`, returns real 400/500 error codes, supports
 * granular `unfollow_doc` / `weekly` actions, and mints a 15-minute `undo` token
 * only after POST confirmation succeeds.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '../../src/config/env'
import { signUnsubscribeToken, verifyUnsubscribeToken } from '../../src/lib/unsubscribeToken'

const SECRET = 'test-unsubscribe-secret-at-least-32-chars'
const USER = '992bb85e-78f8-4747-981a-fd63d9317ff1'
const DOC_ID = 'Zrl8S6a5609d4ViFEf5'

let rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []
let rpcError: Error | null = null
let serviceRoleClient: {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: Error | null }>
} | null = null

const unsubscribeServiceRoleStub = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args })
    if (rpcError) {
      return { data: null, error: rpcError }
    }
    const action = String(args.p_action)
    const prev =
      action === 'undo'
        ? null
        : action === 'unfollow_doc'
          ? { content_email_muted_at: null }
          : { email_frequency: 'daily' }
    return {
      data: {
        success: true,
        user_id: args.p_user_id,
        action,
        email: 'j***@example.com',
        prev,
        message:
          action === 'undo'
            ? 'Your previous email preference has been restored.'
            : 'You have been unsubscribed.'
      },
      error: null
    }
  }
}

// Sticky across files in one `bun test` run, so keep every export other suites read
// and scope the stub to this suite's lifecycle so later files do not hit an rpc-only client.
mock.module('../../src/lib/supabase', () => ({
  SUPABASE_FETCH_TIMEOUT_MS: 10_000,
  getAnonClient: () => null,
  getServiceRoleClient: () => serviceRoleClient
}))

// `config` is read once per process, and an earlier suite may already have loaded it.
const emailConfig = config.email as {
  unsubscribeSecret: string
  unsubscribeSecretPrevious: string
}
const originalSecret = emailConfig.unsubscribeSecret
const originalPreviousSecret = emailConfig.unsubscribeSecretPrevious

describe('email unsubscribe routes', () => {
  let app: Hono
  let token: string

  beforeAll(async () => {
    serviceRoleClient = unsubscribeServiceRoleStub
    emailConfig.unsubscribeSecret = SECRET
    emailConfig.unsubscribeSecretPrevious = ''
    const { default: emailRouter } = await import('../../src/api/email')
    app = new Hono()
    app.route('/api/email', emailRouter)
    token = signUnsubscribeToken({ userId: USER, action: 'digest', secret: SECRET })
  })

  afterAll(() => {
    serviceRoleClient = null
    emailConfig.unsubscribeSecret = originalSecret
    emailConfig.unsubscribeSecretPrevious = originalPreviousSecret
  })

  beforeEach(() => {
    rpcCalls = []
    rpcError = null
  })

  test('GET with a valid token renders action-specific confirm form with noindex and writes nothing', async () => {
    const res = await app.request(`/api/email/unsubscribe?token=${token}`)
    const html = await res.text()

    expect(res.status).toBe(200)
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(html).toContain('Unsubscribe from digests?')
    expect(html).toContain('name="confirm"')
    expect(rpcCalls).toHaveLength(0)
  })

  test('GET with weekly token renders the weekly chat-batching warning', async () => {
    const weeklyToken = signUnsubscribeToken({ userId: USER, action: 'weekly', secret: SECRET })
    const res = await app.request(`/api/email/unsubscribe?token=${weeklyToken}`)
    const html = await res.text()

    expect(res.status).toBe(200)
    expect(html).toContain('Switch to weekly emails?')
    expect(html).toContain('batches chat notification emails')
    expect(html).toContain('>Switch to weekly</button>')
    expect(rpcCalls).toHaveLength(0)
  })

  test('GET with missing or tampered token returns HTTP 400 and writes nothing', async () => {
    const missing = await app.request('/api/email/unsubscribe')
    expect(missing.status).toBe(400)

    const res = await app.request(`/api/email/unsubscribe?token=${token}x`)
    const html = await res.text()

    expect(res.status).toBe(400)
    expect(html).toContain('This unsubscribe link is invalid or has expired.')
    expect(html).not.toContain('name="confirm"')
    expect(rpcCalls).toHaveLength(0)
  })

  test('POST returns HTTP 500 when apply_unsubscribe RPC fails', async () => {
    rpcError = new Error('db timeout')
    const res = await app.request(`/api/email/unsubscribe?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'confirm=yes'
    })
    expect(res.status).toBe(500)
  })

  test('the confirm form POST unsubscribes, mints a 15-minute undo token, and Undo POST restores prev', async () => {
    const unfollowToken = signUnsubscribeToken({
      userId: USER,
      action: 'unfollow_doc',
      doc: DOC_ID,
      secret: SECRET
    })

    const res = await app.request(`/api/email/unsubscribe?token=${unfollowToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'confirm=yes'
    })
    const html = await res.text()

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(html).toContain('Unfollowed document')
    expect(html).toContain('>Undo</button>')
    expect(rpcCalls).toEqual([
      {
        name: 'apply_unsubscribe',
        args: { p_user_id: USER, p_action: 'unfollow_doc', p_document_id: DOC_ID }
      }
    ])

    const match = html.match(/action="\?token=([^"]+)"/)
    expect(match).not.toBeNull()
    const undoToken = decodeURIComponent(match![1]!)
    const verifiedUndo = verifyUnsubscribeToken({ token: undoToken, secret: SECRET })
    expect(verifiedUndo?.act).toBe('undo')
    expect(verifiedUndo?.doc).toBe(DOC_ID)
    expect(verifiedUndo?.prev).toEqual({ content_email_muted_at: null })

    const undoRes = await app.request(`/api/email/unsubscribe?token=${undoToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'confirm=yes'
    })
    const undoHtml = await undoRes.text()
    expect(undoRes.status).toBe(200)
    expect(undoHtml).toContain('Preferences restored')
    expect(undoHtml).not.toContain('>Undo</button>')
    expect(rpcCalls[1]).toEqual({
      name: 'apply_unsubscribe',
      args: {
        p_user_id: USER,
        p_action: 'undo',
        p_document_id: DOC_ID,
        p_prev: { content_email_muted_at: null }
      }
    })
  })

  test('an RFC 8058 one-click POST still answers JSON', async () => {
    const res = await app.request(`/api/email/unsubscribe?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click'
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(rpcCalls).toHaveLength(1)
  })

  test('accepts a rotated token signed with EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS', async () => {
    const previous = 'previous-unsubscribe-secret-at-least-32-chars'
    emailConfig.unsubscribeSecretPrevious = previous
    try {
      const oldToken = signUnsubscribeToken({ userId: USER, action: 'all', secret: previous })
      const res = await app.request(`/api/email/unsubscribe?token=${oldToken}`)
      const html = await res.text()

      expect(res.status).toBe(200)
      expect(html).toContain('Unsubscribe from all emails?')
      expect(html).toContain('name="confirm"')
      expect(rpcCalls).toHaveLength(0)
    } finally {
      emailConfig.unsubscribeSecretPrevious = ''
    }
  })
})
