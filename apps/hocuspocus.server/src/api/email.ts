/**
 * Email routes. There is no per-notification send endpoint. That mail takes the
 * queue path: Supabase email_queue → pg_cron → pgmq → pgmqConsumer → BullMQ →
 * the provider (SMTP or Resend). The worker delivers it, never a request to this router.
 */

import { renderUnsubscribePage } from '@docs.plus/email-templates'
import type { Database, Json } from '@docs.plus/supabase_back/types'
import { zValidator } from '@hono/zod-validator'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'

import { config } from '../config/env'
import { houseEnvelopeHook } from '../http/envelope'
import { verifyServiceRole } from '../lib/auth'
import { recordEmailBounce } from '../lib/email/delivery'
import { recordOptOutInRedis } from '../lib/email/optOutStore'
import { getEmailGatewayHealth } from '../lib/email/queue'
import { validateEmailAddress } from '../lib/email/validateEmail'
import { isRecord } from '../lib/isRecord'
import { emailLogger } from '../lib/logger'
import { emailUnsubscribeActionsTotal } from '../lib/metrics/rest'
import { getRedisClient } from '../lib/redis'
import { getServiceRoleClient } from '../lib/supabase'
import {
  signUnsubscribeToken,
  type UnsubscribeAction,
  type UnsubscribePayload,
  verifyUnsubscribeToken
} from '../lib/unsubscribeToken'
import { emailValidateRateLimiter } from '../middleware'
import { emailBounceSchema, validateEmailBody } from '../schemas/email.schema'
import { renderEmailPreview } from './emailPreview'

const emailRouter = new Hono()

const requireServiceRole: MiddlewareHandler = async (c, next) => {
  if (!verifyServiceRole(c.req.header('Authorization'))) {
    return c.json({ error: 'Unauthorized' }, 401)
  }
  await next()
}

/** Public, so status only (#423). The admin Email setup page has the detail. */
emailRouter.get('/health', async (c) => {
  try {
    const { queue_connected } = await getEmailGatewayHealth()
    const ready = config.email.delivery.status === 'ready'
    return c.json({ status: ready && queue_connected ? 'ok' : 'degraded', queue_connected })
  } catch (err) {
    emailLogger.error({ err }, 'Error getting email health')
    return c.json({ error: 'Failed to get health status' }, 500)
  }
})

emailRouter.get('/status', (c) => {
  return c.json({
    operational: config.email.delivery.status === 'ready',
    timestamp: new Date().toISOString()
  })
})

/** Public. Both answers are 200 `{ isValid }`. */
emailRouter.post(
  '/validate',
  emailValidateRateLimiter,
  zValidator('json', validateEmailBody, houseEnvelopeHook),
  async (c) => {
    const { email } = c.req.valid('json')
    const isValid = await validateEmailAddress(email)
    return c.json({ isValid })
  }
)

/** Hard bounces and complaints auto-disable email for that user inside the RPC. */
emailRouter.post(
  '/bounce',
  zValidator('json', emailBounceSchema, houseEnvelopeHook),
  requireServiceRole,
  async (c) => {
    const event = c.req.valid('json')
    try {
      const bounceId = await recordEmailBounce(event)
      return c.json({
        success: true,
        bounce_id: bounceId,
        auto_suppressed: event.bounce_type === 'hard' || event.bounce_type === 'complaint'
      })
    } catch (err) {
      emailLogger.error({ err }, 'Error processing bounce webhook')
      return c.json({ error: 'Failed to record bounce' }, 500)
    }
  }
)

/** Renders a template against hardcoded sample data, for visual testing only. */
emailRouter.get('/preview/:type', requireServiceRole, (c) => {
  const type = c.req.param('type')
  const html = renderEmailPreview(type, config.email.appUrl, {
    supabaseUrl: config.supabase.url
  })
  if (html === null) {
    return c.json({ error: `Unknown template type: ${type}. Use "notification" or "digest".` }, 400)
  }
  return c.html(html)
})

interface UnsubscribeResult {
  success: boolean
  user_id?: string
  action?: string
  action_description?: string
  message?: string
  email?: string
  prev?: Record<string, unknown> | null
  error?: string
}

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

function parseUnsubscribeResult(data: unknown): UnsubscribeResult {
  if (!isRecord(data)) return { success: false }
  return {
    success: data.success === true,
    user_id: stringOrUndefined(data.user_id),
    action: stringOrUndefined(data.action),
    action_description: stringOrUndefined(data.action_description),
    message: stringOrUndefined(data.message),
    email: stringOrUndefined(data.email),
    prev: isRecord(data.prev) ? data.prev : data.prev === null ? null : undefined,
    error: stringOrUndefined(data.error)
  }
}

type UnsubscribeOutcome =
  | { status: 'ok'; payload: UnsubscribePayload; result: UnsubscribeResult }
  | { status: 'invalid'; message: string }
  | { status: 'unconfigured' }
  | { status: 'failed' }

const INVALID_TOKEN_MESSAGE = 'This unsubscribe link is invalid or has expired.'
const SERVICE_ERROR_PAGE = {
  title: 'Service error',
  message: 'Unable to process your request. Please try again later.'
}
const INVALID_TOKEN_PAGE = { title: 'Unable to unsubscribe', message: INVALID_TOKEN_MESSAGE }

interface UnsubscribeConfirmCopy {
  title: string
  message: string
  confirmLabel: string
  warning?: string
}

const CONFIRM_COPY: Record<UnsubscribeAction, UnsubscribeConfirmCopy> = {
  mentions: {
    title: 'Unsubscribe from mentions?',
    message:
      'Stop receiving email notifications when someone mentions you. Nothing changes until you confirm.',
    confirmLabel: 'Unsubscribe from mentions'
  },
  replies: {
    title: 'Unsubscribe from replies?',
    message:
      'Stop receiving email notifications when someone replies to your messages. Nothing changes until you confirm.',
    confirmLabel: 'Unsubscribe from replies'
  },
  reactions: {
    title: 'Unsubscribe from reactions?',
    message:
      'Stop receiving email notifications when someone reacts to your messages. Nothing changes until you confirm.',
    confirmLabel: 'Unsubscribe from reactions'
  },
  digest: {
    title: 'Unsubscribe from digests?',
    message:
      'Stop receiving Change digest emails from docs.plus. Immediate mention and reply emails stay on. Nothing changes until you confirm.',
    confirmLabel: 'Unsubscribe from digests'
  },
  all: {
    title: 'Unsubscribe from all emails?',
    message:
      'Stop receiving all notification and digest emails from docs.plus. Nothing changes until you confirm.',
    confirmLabel: 'Unsubscribe from all'
  },
  unfollow_doc: {
    title: 'Unfollow this document?',
    message:
      'Stop receiving Change digest emails for this document. Immediate mentions and other documents stay on. Nothing changes until you confirm.',
    confirmLabel: 'Unfollow this document'
  },
  weekly: {
    title: 'Switch to weekly emails?',
    message:
      'Change your email schedule to a single weekly digest. Nothing changes until you confirm.',
    confirmLabel: 'Switch to weekly',
    warning:
      'Switching to weekly also batches chat notification emails (mentions, replies, and reactions) into your weekly digest instead of sending them immediately.'
  },
  undo: {
    title: 'Undo email change?',
    message: 'Restore your previous email notification preference.',
    confirmLabel: 'Undo'
  }
}

const COMPLETED_TITLE: Partial<Record<UnsubscribeAction, string>> = {
  unfollow_doc: 'Unfollowed document',
  weekly: 'Switched to weekly',
  undo: 'Preferences restored'
}

/** The one token check. GET and POST both call it, so they cannot disagree on a token. */
function checkUnsubscribeToken(token: string): UnsubscribePayload | 'unconfigured' | null {
  const secret = config.email.unsubscribeSecret
  if (!secret) {
    emailLogger.error('EMAIL_UNSUBSCRIBE_SECRET is not set — cannot verify unsubscribe tokens')
    return 'unconfigured'
  }
  return verifyUnsubscribeToken({
    token,
    secret,
    previousSecret: config.email.unsubscribeSecretPrevious || undefined
  })
}

const renderRuntimeUnsubscribePage = (
  params: Omit<Parameters<typeof renderUnsubscribePage>[0], 'appUrl'>
): string => renderUnsubscribePage({ ...params, appUrl: config.email.appUrl })

/**
 * Identity comes from the token, which is verified here rather than in Postgres.
 * A missing secret and a missing client are both `unconfigured`: neither is the
 * visitor's fault, and each must not read to them as an expired link.
 */
async function processUnsubscribe(
  token: string,
  via: 'email link' | 'List-Unsubscribe-Post'
): Promise<UnsubscribeOutcome> {
  const supabase = getServiceRoleClient()
  if (!supabase) {
    emailLogger.error('Supabase service-role client is not configured for unsubscribe')
    return { status: 'unconfigured' }
  }

  const payload = checkUnsubscribeToken(token)
  if (payload === 'unconfigured') return { status: 'unconfigured' }
  if (!payload) return { status: 'invalid', message: INVALID_TOKEN_MESSAGE }

  const rpcArgs: Database['public']['Functions']['apply_unsubscribe']['Args'] = {
    p_user_id: payload.uid,
    p_action: payload.act
  }
  if (payload.doc !== undefined) rpcArgs.p_document_id = payload.doc
  if (payload.prev !== undefined) rpcArgs.p_prev = payload.prev as Json

  const { data, error } = await supabase.rpc('apply_unsubscribe', rpcArgs)
  if (error) {
    emailLogger.error({ err: error }, 'apply_unsubscribe RPC failed')
    return { status: 'failed' }
  }

  const result = parseUnsubscribeResult(data)
  if (result.success) {
    emailUnsubscribeActionsTotal.inc({ action: payload.act })
    void recordOptOutInRedis(getRedisClient(), payload.act)
    emailLogger.info(
      { user_id: result.user_id, action: result.action },
      `User unsubscribed via ${via}`
    )
  }
  return { status: 'ok', payload, result }
}

/**
 * Applies the unsubscribe, then renders the outcome as a page, never a JSON error.
 * It writes, so only a POST may call it (#445).
 */
async function applyUnsubscribeAsPage(c: Context, token: string): Promise<Response> {
  try {
    const outcome = await processUnsubscribe(token, 'email link')

    if (outcome.status === 'unconfigured' || outcome.status === 'failed') {
      return c.html(renderRuntimeUnsubscribePage(SERVICE_ERROR_PAGE), 500)
    }
    if (outcome.status === 'invalid') {
      return c.html(renderRuntimeUnsubscribePage(INVALID_TOKEN_PAGE), 400)
    }

    const { payload, result } = outcome

    if (result.success) {
      // Mint a 15-minute signed undo token only after POST confirmation succeeds.
      const undoToken =
        payload.act !== 'undo' && isRecord(result.prev) && config.email.unsubscribeSecret
          ? signUnsubscribeToken({
              userId: payload.uid,
              action: 'undo',
              secret: config.email.unsubscribeSecret,
              doc: payload.doc,
              prev: result.prev
            })
          : undefined

      return c.html(
        renderRuntimeUnsubscribePage({
          title: COMPLETED_TITLE[payload.act] ?? 'Unsubscribed',
          message: result.message || 'Your email preferences have been updated.',
          email: result.email,
          undoToken,
          showHomeLink: true
        }),
        200
      )
    }

    return c.html(
      renderRuntimeUnsubscribePage({
        ...INVALID_TOKEN_PAGE,
        message: result.message || INVALID_TOKEN_MESSAGE
      }),
      400
    )
  } catch (err) {
    emailLogger.error({ err }, 'Error processing unsubscribe')
    return c.html(
      renderRuntimeUnsubscribePage({
        title: 'Error',
        message: 'An unexpected error occurred. Please try again later.'
      }),
      500
    )
  }
}

/**
 * The email link. Mail link scanners open every link, so GET only checks the
 * token and asks. It never writes (#445). The token is the only credential.
 */
emailRouter.get('/unsubscribe', (c) => {
  const token = c.req.query('token')

  if (!token) {
    return c.html(
      renderRuntimeUnsubscribePage({
        title: 'Invalid link',
        message: 'This unsubscribe link is missing required information.'
      }),
      400
    )
  }

  const payload = checkUnsubscribeToken(token)
  if (payload === 'unconfigured') {
    return c.html(renderRuntimeUnsubscribePage(SERVICE_ERROR_PAGE), 500)
  }
  if (!payload) {
    return c.html(renderRuntimeUnsubscribePage(INVALID_TOKEN_PAGE), 400)
  }

  return c.html(
    renderRuntimeUnsubscribePage({
      ...CONFIRM_COPY[payload.act],
      confirm: true
    }),
    200
  )
})

/**
 * The only write. The confirm page's form sends `confirm=yes` and gets a page.
 * Any other body is an RFC 8058 mail client, which sends
 * "List-Unsubscribe=One-Click" and gets JSON.
 */
emailRouter.post(
  '/unsubscribe',
  zValidator('query', z.object({ token: z.string().min(1) }), houseEnvelopeHook),
  async (c) => {
    const { token } = c.req.valid('query')

    const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}))
    if (form.confirm === 'yes') {
      return applyUnsubscribeAsPage(c, token)
    }

    try {
      const outcome = await processUnsubscribe(token, 'List-Unsubscribe-Post')

      if (outcome.status === 'unconfigured') {
        return c.json({ error: 'Service not configured' }, 500)
      }
      if (outcome.status === 'failed') {
        return c.json({ error: 'Failed to process unsubscribe' }, 500)
      }
      if (outcome.status === 'invalid') {
        return c.json({ error: 'Invalid token' }, 400)
      }

      const result = outcome.result
      if (result.success) {
        return c.json({ success: true })
      }

      return c.json({ error: result.error || 'Invalid token' }, 400)
    } catch (err) {
      emailLogger.error({ err }, 'Error processing List-Unsubscribe-Post')
      return c.json({ error: 'Internal error' }, 500)
    }
  }
)

export default emailRouter
