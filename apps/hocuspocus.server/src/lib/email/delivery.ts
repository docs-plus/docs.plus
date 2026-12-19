/**
 * Outbound email rendering, deliverability headers, provider delivery,
 * Supabase status settling (batched), bounce recording, and unsubscribe URLs.
 */

import { createHash, randomUUID } from 'node:crypto'

import {
  buildAccessRequestEmail,
  buildAccessRequestOutcomeEmail,
  buildDigestEmail,
  buildDocumentInviteEmail,
  buildListUnsubscribeHeaders,
  buildNotificationEmailText,
  buildOwnershipTransferEmail,
  buildOwnershipTransferStatusEmail,
  type EmailFooter,
  getEmailSubject,
  renderNotificationEmail
} from '@docs.plus/email-templates'
import { trustedAvatarUrl } from '@docs.plus/pad-url'
import type { Database } from '@docs.plus/supabase_back/types'

import type { EmailConfig } from '../../config/email'
import { config } from '../../config/env'
import {
  buildInviteUrl,
  isUsableInviteSecret,
  signEmailInviteToken,
  signOwnershipTransferToken
} from '../../modules/document-sharing/domain/inviteTokens'
import type {
  EmailBounceEvent,
  EmailJobData,
  EmailResult,
  EmailStatus,
  NotificationType
} from '../../types/email.types'
import { chunkIds } from '../concurrency'
import { emailLogger } from '../logger'
import { maskEmail, maskEmailsIn } from '../maskEmail'
import { emailBouncesTotal } from '../metrics/registry'
import { padLink } from '../padLink'
import { sanitizePlainText } from '../sanitizePlainText'
import { getServiceRoleClient } from '../supabase'
import { signUnsubscribeToken, type UnsubscribeAction } from '../unsubscribeToken'
import { isUuid } from '../uuid'
import { getEmailProvider } from './providers'
import { type EmailMessage, EmailSendError, type SentEmail } from './providers/types'

/**
 * Both shapes of the one unsubscribe endpoint, so the route path is written
 * once. `next.config.js` rewrites `/unsubscribe` on the app domain to `UNSUBSCRIBE_ROUTE`
 * here; that rewrite is the only other place allowed to name this path.
 */
const UNSUBSCRIBE_ROUTE = '/api/email/unsubscribe'

/** What a reader clicks. Stays on the app domain, which a consent link needs. */
export const unsubscribeLinkUrl = (appUrl: string, token: string): string =>
  `${appUrl}/unsubscribe?token=${token}`

/** RFC 8058. A mail client POSTs this and runs no JavaScript, so it hits the API. */
export const oneClickUrl = (apiOrigin: string, token: string): string =>
  `${apiOrigin}${UNSUBSCRIBE_ROUTE}?token=${token}`

/** The email_queue rows an EmailJobData or pgmq email payload settles. */
export function emailQueueIds(
  source:
    EmailJobData | { type?: string; queue_id?: string | null; queue_ids?: readonly string[] | null }
): string[] {
  if ('payload' in source) {
    if (source.type === 'notification') {
      return source.payload.queue_id ? [source.payload.queue_id] : []
    }
    if (source.type === 'digest') return source.payload.queue_ids ?? []
    return []
  }
  if (source.type === 'digest') return source.queue_ids ? [...source.queue_ids] : []
  return source.queue_id ? [source.queue_id] : []
}

export function emailJobRecipients(data: EmailJobData): string[] {
  switch (data.type) {
    case 'generic':
      return data.payload.to.filter(Boolean)
    case 'document-invite':
    case 'access-request':
    case 'access-request-outcome':
    case 'ownership-transfer':
    case 'ownership-transfer-status':
      return data.payload.recipientEmail ? [data.payload.recipientEmail] : []
    case 'notification':
    case 'digest':
      return data.payload.to ? [data.payload.to] : []
  }
}

/** A send with no job never retries, so its key only has to be unique. */
export const inlineIdempotencyKey = (namespace: string, id: string): string =>
  `${namespace}/inline/${id}`

/**
 * Which unsubscribe a mail offers. Exhaustive on purpose: adding a notification
 * type must not silently fall through to turning off every email.
 */
const ACTION_FOR_TYPE: Record<NotificationType, UnsubscribeAction> = {
  mention: 'mentions',
  reply: 'replies',
  reaction: 'reactions',
  message: 'all',
  thread_message: 'all',
  channel_event: 'all',
  content_change: 'all'
}

const UNSUBSCRIBE_TEXT: Record<UnsubscribeAction, string> = {
  mentions: 'Unsubscribe from mentions',
  replies: 'Unsubscribe from replies',
  reactions: 'Unsubscribe from reactions',
  digest: 'Unsubscribe from digests',
  all: 'Unsubscribe from all',
  unfollow_doc: 'Unfollow doc',
  weekly: 'Switch to weekly',
  undo: 'Undo'
}

interface ResolveUnsubscribeOptions {
  /** Single-document scope: adds a signed `unfollow_doc` footer action. */
  documentId?: string
  /** Daily digest scope: adds a signed `weekly` downgrade footer action. */
  includeWeekly?: boolean
  secret?: string
  appUrl?: string
  apiOrigin?: string | null
}

/**
 * One action, one signature, both URL shapes. The footer label and the header
 * therefore always describe the same scope. A missing secret still sends the
 * mail: blocking every notification on one config slip is worse.
 */
function resolveUnsubscribe(
  userId: string,
  action: UnsubscribeAction,
  nowSeconds?: number,
  options?: ResolveUnsubscribeOptions
): { footer: EmailFooter; oneClick?: string } | undefined {
  const secret = options?.secret ?? config.email.unsubscribeSecret
  if (!secret) {
    emailLogger.error({ userId }, 'EMAIL_UNSUBSCRIBE_SECRET is not set — footer link has no token')
    return undefined
  }
  const appUrl = options?.appUrl ?? config.email.appUrl
  const token = signUnsubscribeToken({ userId, action, secret, nowSeconds })
  const apiOrigin = options && 'apiOrigin' in options ? options.apiOrigin : config.app.publicUrl

  const unfollowDocUrl = options?.documentId
    ? unsubscribeLinkUrl(
        appUrl,
        signUnsubscribeToken({
          userId,
          action: 'unfollow_doc',
          doc: options.documentId,
          secret,
          nowSeconds
        })
      )
    : undefined

  const weeklyUrl = options?.includeWeekly
    ? unsubscribeLinkUrl(
        appUrl,
        signUnsubscribeToken({ userId, action: 'weekly', secret, nowSeconds })
      )
    : undefined

  return {
    footer: {
      unsubscribeUrl: unsubscribeLinkUrl(appUrl, token),
      unsubscribeText: UNSUBSCRIBE_TEXT[action],
      preferencesUrl: `${appUrl}/#settings?tab=notifications`,
      ...(unfollowDocUrl ? { unfollowDocUrl } : {}),
      ...(weeklyUrl ? { weeklyUrl } : {})
    },
    // Absent origin means no header: a dead one tells the client the
    // unsubscribe worked when nothing was written.
    oneClick: apiOrigin ? oneClickUrl(apiOrigin, token) : undefined
  }
}

/** Job's own timestamp in ms, so every retry renders identical tokens and footer year. */
const jobTimestampMs = (createdAt: string): number => {
  const parsed = Date.parse(createdAt)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

/** Below the worker's 60 s lock, so a slow send fails before BullMQ calls the job stalled. */
const EMAIL_SEND_TIMEOUT_MS = 15_000

const SUBJECT_MAX_CHARS = 150

// A user-set name forms part of some subjects, and a control character there
// can split a header line.
const cleanSubject = (subject: string): string => sanitizePlainText(subject, SUBJECT_MAX_CHARS)

function mailDomain(appUrl: string): string {
  try {
    return new URL(appUrl).hostname || 'docs.plus'
  } catch {
    return 'docs.plus'
  }
}

/** RFC 2919 List-ID header for Change & chat digests. */
function buildDigestListIdHeader(
  documents: ReadonlyArray<{ workspace_id: string; name: string }>,
  appUrl: string
): string {
  const domain = mailDomain(appUrl)
  const [doc] = documents
  if (documents.length === 1 && doc) {
    const label = sanitizePlainText(doc.name, 80).replace(/["<>\\]/g, '')
    const listToken = doc.workspace_id.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'doc'
    return label ? `"${label}" <digest-${listToken}.${domain}>` : `<digest-${listToken}.${domain}>`
  }
  return `"docs.plus digest" <digest.${domain}>`
}

/** RFC 5322 deterministic thread message-id per (document, channel) for inbox threading. */
function buildChannelThreadHeaders(
  documentId: string | undefined,
  channelId: string | undefined,
  appUrl: string
): Record<string, string> {
  if (!channelId) return {}
  const domain = mailDomain(appUrl)
  const hash = createHash('sha256')
    .update(`${documentId ?? ''}|${channelId}`)
    .digest('hex')
    .slice(0, 24)
  const threadId = `<channel-${hash}@${domain}>`
  return {
    'In-Reply-To': threadId,
    References: threadId
  }
}

/** The worker never starts on `invalid`, but the inline path can still reach it. */
export function readyEmailDelivery(): Extract<EmailConfig, { status: 'ready' }> {
  const delivery = config.email.delivery
  if (delivery.status !== 'ready') {
    throw new EmailSendError('operator', `email_config_${delivery.status}`, 'email is not set up')
  }
  return delivery
}

export interface BuildEmailMessageOptions {
  from?: string
  appUrl?: string
  supabaseUrl?: string
  replyTo?: string
  unsubscribeSecret?: string
  inviteLinkSecret?: string
  apiOrigin?: string | null
}

/** Renders from the job data and its `created_at` only, so a retry sends the same body. */
export function buildEmailMessage(
  data: EmailJobData,
  options?: BuildEmailMessageOptions
): EmailMessage {
  const from = options?.from ?? readyEmailDelivery().from
  const appUrl = options?.appUrl ?? config.email.appUrl
  const supabaseUrl = options?.supabaseUrl ?? config.supabase.url
  const defaultReplyTo = options && 'replyTo' in options ? options.replyTo : config.email.replyTo
  const unsubOverrides = {
    ...(options?.unsubscribeSecret !== undefined ? { secret: options.unsubscribeSecret } : {}),
    ...(options?.appUrl !== undefined ? { appUrl: options.appUrl } : {}),
    ...(options && 'apiOrigin' in options ? { apiOrigin: options.apiOrigin } : {})
  }
  const timestampMs = jobTimestampMs(data.created_at)
  const nowSeconds = Math.floor(timestampMs / 1000)
  const year = new Date(timestampMs).getUTCFullYear()
  const tags = { email_type: data.type }

  const transactionalMessage = (
    to: string,
    rendered: { subject: string; html: string; text: string }
  ): EmailMessage => ({
    from,
    to: [to],
    ...(defaultReplyTo ? { replyTo: defaultReplyTo } : {}),
    subject: cleanSubject(rendered.subject),
    html: rendered.html,
    text: rendered.text,
    headers: { 'Auto-Submitted': 'auto-generated' },
    tags
  })

  const buildSignedInviteUrl = (
    id: string | undefined,
    label: string,
    sign: (id: string, secret: string) => string
  ): string => {
    const secret = options?.inviteLinkSecret ?? config.security.inviteLinkSecret
    if (!id || !isUsableInviteSecret(secret)) {
      throw new EmailSendError(
        'operator',
        'invite_secret_missing',
        `INVITE_LINK_SECRET is not configured for ${label}`
      )
    }
    return buildInviteUrl(appUrl, sign(id, secret))
  }

  switch (data.type) {
    case 'notification': {
      const { payload } = data
      const userId = payload.recipient_id

      // The consumer builds the pad link. A job queued before it did opens Home,
      // never `?chatroom=` on Home, which opens no chat.
      const actionUrl = payload.action_url || `${appUrl}/`

      const unsub = userId
        ? resolveUnsubscribe(userId, ACTION_FOR_TYPE[payload.notification_type], nowSeconds, {
            ...unsubOverrides,
            documentId: payload.document_id
          })
        : undefined

      const headers: Record<string, string> = {
        'Auto-Submitted': 'auto-generated',
        ...buildChannelThreadHeaders(payload.document_id, payload.channel_id, appUrl),
        ...(unsub?.oneClick ? buildListUnsubscribeHeaders(unsub.oneClick) : {})
      }

      return {
        from,
        to: [payload.to],
        ...(defaultReplyTo ? { replyTo: defaultReplyTo } : {}),
        subject: cleanSubject(
          getEmailSubject(payload.notification_type, payload.sender_name, payload.document_name)
        ),
        html: renderNotificationEmail({
          recipientName: payload.recipient_name,
          senderName: payload.sender_name,
          notificationType: payload.notification_type,
          messagePreview: payload.message_preview,
          actionUrl,
          senderAvatarUrl: trustedAvatarUrl(payload.sender_avatar_url, supabaseUrl) ?? undefined,
          documentName: payload.document_name,
          channelName: payload.channel_name,
          footer: unsub?.footer,
          appUrl,
          supabaseUrl,
          year
        }),
        text: buildNotificationEmailText({
          recipientName: payload.recipient_name,
          senderName: payload.sender_name,
          notificationType: payload.notification_type,
          messagePreview: payload.message_preview,
          actionUrl,
          documentName: payload.document_name,
          channelName: payload.channel_name,
          footer: unsub?.footer,
          appUrl
        }),
        headers,
        tags
      }
    }

    case 'digest': {
      const { payload } = data
      const userId = payload.recipient_id
      const singleDocId =
        payload.documents.length === 1 ? payload.documents[0]?.workspace_id : undefined
      const unsub = userId
        ? resolveUnsubscribe(userId, 'digest', nowSeconds, {
            ...unsubOverrides,
            documentId: singleDocId,
            includeWeekly: payload.frequency === 'daily'
          })
        : undefined
      const digest = buildDigestEmail({
        recipientName: payload.recipient_name,
        recipientAvatarUrl:
          trustedAvatarUrl(payload.recipient_avatar_url, supabaseUrl) ?? undefined,
        frequency: payload.frequency,
        documents: payload.documents,
        periodEnd: payload.period_end,
        footer: unsub?.footer,
        appUrl,
        supabaseUrl,
        year,
        ...(payload.max_bytes !== undefined ? { maxBytes: payload.max_bytes } : {})
      })
      const headers: Record<string, string> = {
        'Auto-Submitted': 'auto-generated',
        'List-ID': buildDigestListIdHeader(payload.documents, appUrl),
        ...(unsub?.oneClick ? buildListUnsubscribeHeaders(unsub.oneClick) : {})
      }
      return {
        from,
        to: [payload.to],
        ...(defaultReplyTo ? { replyTo: defaultReplyTo } : {}),
        subject: cleanSubject(digest.subject),
        html: digest.html,
        text: digest.text,
        headers,
        tags
      }
    }

    case 'generic': {
      const { payload } = data
      const replyTo = payload.reply_to ?? defaultReplyTo
      return {
        from,
        to: payload.to,
        subject: cleanSubject(payload.subject),
        html: payload.html,
        text: payload.text || '',
        ...(replyTo ? { replyTo } : {}),
        headers: { 'Auto-Submitted': 'auto-generated' },
        tags
      }
    }

    case 'document-invite': {
      const { payload } = data
      const actionUrl = payload.isDirectGrant
        ? padLink(payload.documentSlug, { kind: 'document' }, appUrl)
        : buildSignedInviteUrl(payload.inviteId, 'invite emails', signEmailInviteToken)

      return transactionalMessage(
        payload.recipientEmail,
        buildDocumentInviteEmail({
          inviterName: payload.inviterName,
          inviterAvatarUrl: trustedAvatarUrl(payload.inviterAvatarUrl, supabaseUrl) ?? undefined,
          documentTitle: payload.documentTitle,
          role: payload.role,
          actionUrl,
          note: payload.note,
          isDirectGrant: payload.isDirectGrant,
          appUrl,
          supabaseUrl,
          year
        })
      )
    }

    case 'access-request': {
      const { payload } = data
      const actionUrl = `${padLink(payload.documentSlug, { kind: 'document' }, appUrl)}?share=requests`
      return transactionalMessage(
        payload.recipientEmail,
        buildAccessRequestEmail({
          requesterName: payload.requesterName,
          requesterEmail: payload.requesterEmail,
          requesterAvatarUrl:
            trustedAvatarUrl(payload.requesterAvatarUrl, supabaseUrl) ?? undefined,
          documentTitle: payload.documentTitle,
          requestedRole: payload.requestedRole,
          actionUrl,
          note: payload.note,
          appUrl,
          supabaseUrl,
          year
        })
      )
    }

    case 'access-request-outcome': {
      const { payload } = data
      const shared = {
        documentTitle: payload.documentTitle,
        actionUrl: padLink(payload.documentSlug, { kind: 'document' }, appUrl),
        responderName: payload.responderName,
        responderAvatarUrl: trustedAvatarUrl(payload.responderAvatarUrl, supabaseUrl) ?? undefined,
        appUrl,
        supabaseUrl,
        year
      }
      const rendered =
        payload.outcome === 'approved'
          ? buildAccessRequestOutcomeEmail({
              ...shared,
              outcome: 'approved',
              grantedRole: payload.grantedRole ?? 'view'
            })
          : buildAccessRequestOutcomeEmail({
              ...shared,
              outcome: 'declined',
              cooldownDays: payload.cooldownDays ?? 7
            })
      return transactionalMessage(payload.recipientEmail, rendered)
    }

    case 'ownership-transfer': {
      const { payload } = data
      const actionUrl = buildSignedInviteUrl(
        payload.transferId,
        'ownership transfer emails',
        signOwnershipTransferToken
      )
      return transactionalMessage(
        payload.recipientEmail,
        buildOwnershipTransferEmail({
          fromOwnerName: payload.fromOwnerName,
          fromOwnerAvatarUrl:
            trustedAvatarUrl(payload.fromOwnerAvatarUrl, supabaseUrl) ?? undefined,
          documentTitle: payload.documentTitle,
          actionUrl,
          recipientEmail: payload.recipientEmail,
          expiresDays: payload.expiresDays ?? 7,
          appUrl,
          supabaseUrl,
          year
        })
      )
    }

    case 'ownership-transfer-status': {
      const { payload } = data
      return transactionalMessage(
        payload.recipientEmail,
        buildOwnershipTransferStatusEmail({
          status: payload.status,
          actorName: payload.actorName,
          actorAvatarUrl: trustedAvatarUrl(payload.actorAvatarUrl, supabaseUrl) ?? undefined,
          documentTitle: payload.documentTitle,
          actionUrl: padLink(payload.documentSlug, { kind: 'document' }, appUrl),
          appUrl,
          supabaseUrl,
          year
        })
      )
    }

    default: {
      const _exhaustive: never = data
      throw new Error(`Unknown email type: ${String((_exhaustive as { type?: unknown }).type)}`)
    }
  }
}

/**
 * The one provider call. It owns the deadline and the one log line per send,
 * and rethrows the provider's EmailSendError untouched. The failure line is the
 * only one that carries `err`, so the err_kind alerts count each failure once.
 */
export async function deliverEmail(
  message: EmailMessage,
  { idempotencyKey, jobId }: { idempotencyKey: string; jobId: string }
): Promise<SentEmail> {
  const { keyNamespace } = readyEmailDelivery()
  const provider = getEmailProvider()
  if (!provider) throw new EmailSendError('operator', 'email_config_invalid', 'email is not set up')

  const to = message.to.map(maskEmail).join(',')
  const startedAt = Date.now()
  try {
    const sent = await provider.send(
      { ...message, tags: { ...message.tags, job_id: jobId, ns: keyNamespace } },
      { signal: AbortSignal.timeout(EMAIL_SEND_TIMEOUT_MS), idempotencyKey }
    )
    emailLogger.info(
      {
        jobId,
        provider: provider.name,
        messageId: sent.messageId,
        durationMs: Date.now() - startedAt,
        to
      },
      'Email sent'
    )
    return sent
  } catch (err) {
    emailLogger.error(
      { err, jobId, provider: provider.name, durationMs: Date.now() - startedAt, to },
      'Email send failed'
    )
    throw err
  }
}

/**
 * A send with no job: no-Redis mode and the new-document mail. Nothing retries
 * it, so a failure is final and the caller must not send a second time.
 */
export async function sendEmailInline(data: EmailJobData): Promise<EmailResult> {
  const queue_id = data.type === 'notification' ? data.payload.queue_id : undefined
  if (config.email.delivery.status === 'off') {
    return { success: false, skipped: true, error: 'email not configured', queue_id }
  }

  const id = randomUUID()
  try {
    const message = buildEmailMessage(data)
    const sent = await deliverEmail(message, {
      jobId: id,
      idempotencyKey: inlineIdempotencyKey(readyEmailDelivery().keyNamespace, id)
    })
    return { success: true, message_id: sent.messageId, queue_id }
  } catch (err) {
    // deliverEmail already logged a provider failure, and `invalid` pages on its own line.
    if (!(err instanceof EmailSendError)) emailLogger.error({ err }, 'Email build failed')
    return {
      success: false,
      error: maskEmailsIn(err instanceof Error ? err.message : String(err)),
      queue_id
    }
  }
}

const EMAIL_STATUS_CHUNK_SIZE = 200

/**
 * Batched Supabase `email_queue` status settle via `.in('id', chunk)` in 200-row chunks.
 * Masks error messages and guards non-`sent` writes with `.neq('status', 'sent')` so a
 * delivered row can never be overwritten. Pass `throwOnError: true` inside the BullMQ
 * worker so a settle outage retries safely via `EmailSentLog` without resending mail.
 */
export async function updateSupabaseEmailStatuses(
  queueIds: readonly string[],
  update: {
    status: EmailStatus
    sent_at?: string
    error_message?: string
  },
  options?: { throwOnError?: boolean }
): Promise<void> {
  const uniqueIds = [...new Set(queueIds.filter(isUuid))]
  if (uniqueIds.length === 0) return

  const supabase = getServiceRoleClient()
  if (!supabase) {
    emailLogger.debug('Supabase not configured - skipping status callback')
    return
  }

  const updateData: Database['public']['Tables']['email_queue']['Update'] = {
    status: update.status
  }
  if (update.sent_at) updateData.sent_at = update.sent_at
  if (update.status === 'sent') updateData.error_message = null
  else if (update.error_message) updateData.error_message = maskEmailsIn(update.error_message)

  await Promise.all(
    chunkIds(uniqueIds, EMAIL_STATUS_CHUNK_SIZE).map(async (chunk) => {
      try {
        let query = supabase.from('email_queue').update(updateData).in('id', chunk)
        // A delivered mail stays 'sent'. A sibling's failure, a stale redelivery or
        // a skip cannot undo it, and the filter makes the check atomic per row.
        if (update.status !== 'sent') query = query.neq('status', 'sent')
        const { error } = await query

        if (error) {
          emailLogger.error(
            { err: error, count: chunk.length, status: update.status },
            'Failed to batch-update email statuses'
          )
          if (options?.throwOnError) {
            throw new Error(`Failed to settle email_queue statuses: ${error.message}`)
          }
        }
      } catch (err) {
        if (options?.throwOnError) throw err
        emailLogger.error(
          { err, count: chunk.length, status: update.status },
          'Error batch-updating email statuses'
        )
      }
    })
  )
}

/**
 * The one writer for `email_bounces`. The RPC turns email off for a hard bounce
 * or a complaint. Throws on a missing client or an RPC error, so a webhook can
 * answer 5xx and let the provider retry.
 */
export async function recordEmailBounce({
  email,
  bounce_type,
  provider,
  reason
}: EmailBounceEvent): Promise<string> {
  const client = getServiceRoleClient()
  if (!client) throw new Error('Supabase service-role client is not configured')

  const { data, error } = await client.rpc('record_email_bounce', {
    p_email: email,
    p_bounce_type: bounce_type,
    p_provider: provider || undefined,
    p_reason: reason ? maskEmailsIn(reason) : undefined
  })
  if (error) throw new Error('record_email_bounce failed', { cause: error })

  emailBouncesTotal.inc({ type: bounce_type })
  emailLogger.info({ to: maskEmail(email), bounce_type, provider }, 'Email bounce recorded')
  return data as string
}
