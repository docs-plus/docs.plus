/**
 * Admin new-document notification email + atomic hourly Redis rate cap.
 * Lives outside `delivery.ts` so it can statically import `queueEmail` from `queue.ts`
 * without a `delivery <-> queue` cycle.
 */

import { buildNewDocumentEmailText, renderNewDocumentEmail } from '@docs.plus/email-templates'

import { config } from '../../config/env'
import type { EmailJobData, GenericEmailRequest } from '../../types/email.types'
import { emailLogger } from '../logger'
import { padLink } from '../padLink'
import { getRedisClient } from '../redis'
import { trustedAvatarUrl } from '../trustedAvatarUrl'
import { TIMED_OUT, withinTimeout } from '../withinTimeout'
import { deterministicJobId, queueEmail } from './queue'

export interface NewDocumentEmailParams {
  documentId: string
  documentName: string
  slug: string
  creatorEmail?: string
  creatorId?: string
  creatorName?: string
  creatorAvatarUrl?: string
  createdAt: Date
}

export const NEW_DOC_RATE_KEY = 'email:new-doc-rate:hour'
export const NEW_DOC_RATE_LIMIT = 20
const NEW_DOC_RATE_WINDOW_S = 3600
const NEW_DOC_RATE_TIMEOUT_MS = 2_000

const NEW_DOC_RATE_LUA = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 or redis.call('TTL', KEYS[1]) == -1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
`

export interface NewDocRateStore {
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>
}

/** Caps new-document emails at 20 per hour atomically; fails open when Redis is absent or down. */
export async function allowNewDocumentNotification(
  redis: NewDocRateStore | null,
  timeoutMs = NEW_DOC_RATE_TIMEOUT_MS
): Promise<boolean> {
  if (!redis) return true
  try {
    const raw = await withinTimeout(
      redis.eval(NEW_DOC_RATE_LUA, 1, NEW_DOC_RATE_KEY, NEW_DOC_RATE_WINDOW_S),
      timeoutMs
    )
    if (raw === TIMED_OUT) return true
    const count = Number(raw)
    return !Number.isFinite(count) || count <= NEW_DOC_RATE_LIMIT
  } catch (err) {
    emailLogger.warn({ err }, 'New-document rate cap check failed; failing open')
    return true
  }
}

/** Production only — skips in development or when delivery is `off` before burning rate quota. */
export const sendNewDocumentNotification = async (
  params: NewDocumentEmailParams
): Promise<boolean> => {
  if (config.app.env !== 'production') {
    emailLogger.debug('Skipping new document notification (non-production environment)')
    return false
  }

  if (config.email.delivery.status === 'off') {
    emailLogger.debug('Email delivery is off, skipping new document notification')
    return false
  }

  const recipients = config.email.notificationEmails
  if (recipients.length === 0) {
    emailLogger.debug('NEW_DOCUMENT_NOTIFICATION_EMAILS not configured, skipping notification')
    return false
  }

  if (!(await allowNewDocumentNotification(getRedisClient()))) {
    emailLogger.warn(
      { documentId: params.documentId, limit: NEW_DOC_RATE_LIMIT },
      'New-document notification hourly rate limit reached; skipping'
    )
    return false
  }

  const appUrl = config.email.appUrl
  const supabaseUrl = config.supabase.url
  const documentUrl = padLink(params.slug, { kind: 'document' }, appUrl)
  const creatorDisplay = params.creatorName || params.creatorEmail || 'Anonymous'
  const createdIso = params.createdAt.toISOString()

  const html = renderNewDocumentEmail({
    documentName: params.documentName,
    documentUrl,
    creatorName: creatorDisplay,
    creatorEmail: params.creatorEmail,
    creatorAvatarUrl: trustedAvatarUrl(params.creatorAvatarUrl, supabaseUrl) ?? undefined,
    createdAt: createdIso,
    slug: params.slug,
    documentId: params.documentId,
    appUrl,
    supabaseUrl,
    year: params.createdAt.getUTCFullYear()
  })

  const text = buildNewDocumentEmailText({
    documentName: params.documentName,
    documentUrl,
    creatorName: creatorDisplay,
    creatorEmail: params.creatorEmail,
    slug: params.slug,
    documentId: params.documentId,
    createdAt: createdIso
  })

  const createdAt = new Date().toISOString()
  const subject = `New Document: ${params.documentName}`

  const results = await Promise.allSettled(
    recipients.map(async (recipient) => {
      const jobData: EmailJobData = {
        type: 'generic',
        payload: {
          to: [recipient],
          subject,
          html,
          text
        } satisfies GenericEmailRequest,
        created_at: createdAt
      }
      const queued = await queueEmail(
        jobData,
        deterministicJobId('new-doc', params.documentId, recipient)
      )
      return 'jobId' in queued ? true : queued.inline.success
    })
  )

  return results.some((result) => result.status === 'fulfilled' && result.value)
}
