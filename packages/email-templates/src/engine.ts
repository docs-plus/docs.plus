/** eta compiles each `.eta` on first render. Helpers are `it.h`; bodies wrap in base.eta. */

import { Eta } from 'eta'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import { countDocumentItems, type DigestBlock } from './digestWalk'
import {
  avatar,
  type EmailFooter,
  escapeHtml,
  footerLinks,
  renderDarkThemeCss,
  safeHttpUrl,
  templateHelpers,
  truncate
} from './helpers'
import { APP_NAME, COLORS, LEGAL_REASON, resolveAppUrl } from './tokens'
import type {
  AccessRequestEmailParams,
  AccessRequestOutcomeEmailParams,
  DigestDocument,
  DocumentInviteEmailParams,
  InviteEmailRole,
  NormalizedAccessRequestOutcomeView,
  NormalizedAccessRequestView,
  NormalizedDocumentInviteView,
  NormalizedOwnershipTransferStatusView,
  NormalizedOwnershipTransferView,
  NotificationType,
  OwnershipTransferEmailParams,
  OwnershipTransferStatusEmailParams
} from './types'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TEMPLATES_DIR = join(__dirname, '..', 'templates')

const eta = new Eta({
  views: TEMPLATES_DIR,
  cache: true,
  autoEscape: true, // <%=  %> auto-escapes HTML; use <%~ %> for pre-rendered HTML
  autoTrim: false // preserve whitespace (important for email HTML)
})

function compactEmailHtml(html: string): string {
  return html.replace(/\n[ \t]*\n+/g, '\n').trim()
}

function adminFooterHtml(appUrl: string): string {
  return `<a href="${escapeHtml(appUrl)}" class="dp-link" style="color: ${COLORS.primaryInk}; font-weight: 600; text-decoration: none;">Go to ${APP_NAME}</a>`
}

function baseData(
  extra: Record<string, unknown> = {},
  appUrl?: string,
  year?: number,
  supabaseUrl?: string
) {
  const resolvedSupabaseUrl =
    supabaseUrl !== undefined
      ? supabaseUrl
      : process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  return {
    h: {
      ...templateHelpers,
      avatar: (name: string, avatarUrl?: string, size?: number) =>
        avatar(name, avatarUrl, size, resolvedSupabaseUrl),
      APP_URL: resolveAppUrl(appUrl)
    },
    year: typeof year === 'number' && Number.isFinite(year) ? year : new Date().getFullYear(),
    ...extra
  }
}

interface LayoutOptions {
  frame?: 'card' | 'sheet'
  appUrl?: string
  supabaseUrl?: string
  year?: number
  title?: string
  preheader?: string
  headerMeta?: string
  headerTag?: string
  footerReason?: string
}

function wrapInLayout(bodyHtml: string, footerHtml: string, options: LayoutOptions = {}): string {
  const frame = options.frame ?? 'card'
  const { mediaDark, outlookDark } = renderDarkThemeCss(frame)
  return compactEmailHtml(
    eta.render(
      'base',
      baseData(
        {
          body: bodyHtml,
          footerHtml,
          frame,
          darkMediaCss: mediaDark,
          darkOutlookCss: outlookDark,
          title: options.title,
          preheader: options.preheader,
          headerMeta: options.headerMeta,
          headerTag: options.headerTag,
          footerReason: options.footerReason
        },
        options.appUrl,
        options.year,
        options.supabaseUrl
      )
    )
  )
}

function renderWithLayout(
  templateName: string,
  data: Record<string, unknown>,
  footerHtml: string,
  options: LayoutOptions = {}
): string {
  const bodyHtml = eta.render(
    templateName,
    baseData({ ...data, footerHtml }, options.appUrl, options.year, options.supabaseUrl)
  )
  return wrapInLayout(bodyHtml, footerHtml, options)
}

export function renderNotificationEmail(params: {
  recipientName: string
  senderName: string
  notificationType: NotificationType
  messagePreview: string
  actionUrl: string
  senderAvatarUrl?: string
  documentName?: string
  channelName?: string
  footer?: EmailFooter
  appUrl?: string
  supabaseUrl?: string
  year?: number
}): string {
  const { footer, notificationType, appUrl, supabaseUrl, year, ...rest } = params
  const subject = getEmailSubject(notificationType, params.senderName)
  const fullSubject = getEmailSubject(notificationType, params.senderName, params.documentName)
  const cleanPreview = (params.messagePreview || '').trim()
  const preheader = [
    params.channelName ? `#${params.channelName}` : '',
    cleanPreview ? `"${truncate(cleanPreview, 100)}"` : 'media attachment'
  ]
    .filter(Boolean)
    .join(': ')

  const resolvedAppUrl = resolveAppUrl(appUrl)
  const safeActionUrl = safeHttpUrl(params.actionUrl) ?? resolvedAppUrl
  return renderWithLayout(
    'notification',
    { ...rest, actionUrl: safeActionUrl, notificationType, subject },
    footerLinks(footer, appUrl),
    {
      frame: 'card',
      appUrl,
      supabaseUrl,
      year,
      title: fullSubject,
      preheader,
      headerMeta: 'Instant alert',
      footerReason: LEGAL_REASON
    }
  )
}

/**
 * One item is one chat line, in a card or under a heading, or one
 * `content_changes` block. Heading chats leave their channel card, so the
 * sections must be counted too, or the subject undercounts the mail.
 */
export function countDigestItems(documents: ReadonlyArray<DigestDocument>): number {
  return documents.reduce((sum, doc) => sum + countDocumentItems(doc), 0)
}

/** Internal: `buildDigestEmail` in `templates.ts` is the one entry point. */
export function renderDigestEmail(params: {
  blocks: DigestBlock[]
  footer?: EmailFooter
  appUrl?: string
  supabaseUrl?: string
  year?: number
  title?: string
  preheader?: string
}): string {
  return renderWithLayout(
    'digest',
    { blocks: params.blocks },
    footerLinks(params.footer, params.appUrl),
    {
      frame: 'sheet',
      appUrl: params.appUrl,
      supabaseUrl: params.supabaseUrl,
      year: params.year,
      title: params.title,
      preheader: params.preheader,
      footerReason: LEGAL_REASON
    }
  )
}

export function renderNewDocumentEmail(params: {
  documentName: string
  documentUrl: string
  creatorName: string
  creatorEmail?: string
  creatorAvatarUrl?: string
  createdAt: string
  slug: string
  documentId: string
  appUrl?: string
  supabaseUrl?: string
  year?: number
}): string {
  const { appUrl, supabaseUrl, year, ...rest } = params
  const resolvedAppUrl = resolveAppUrl(appUrl)
  const safeDocumentUrl = safeHttpUrl(params.documentUrl) ?? resolvedAppUrl
  const preheader = `Created by ${params.creatorName}${params.creatorEmail ? ` (${params.creatorEmail})` : ''}`
  return renderWithLayout(
    'new-document',
    { ...rest, documentUrl: safeDocumentUrl },
    adminFooterHtml(resolvedAppUrl),
    {
      frame: 'card',
      appUrl: resolvedAppUrl,
      supabaseUrl,
      year,
      title: `New document: ${params.documentName}`,
      preheader,
      headerTag: 'Admin alert',
      footerReason:
        'Operational admin alert · Recipient list comes from EMAIL_NOTIFICATION_RECIPIENTS.'
    }
  )
}

const INVITE_ROLE_LABELS: Record<InviteEmailRole, string> = {
  full: 'Full access',
  edit: 'Can edit',
  comment: 'Can comment',
  view: 'Can view'
}

/** Normalizes invite email fields once so HTML and plain-text copies never drift. */
export function resolveDocumentInviteView(
  params: DocumentInviteEmailParams
): NormalizedDocumentInviteView {
  const inviter = params.inviterName.trim() || 'Someone'
  const title = params.documentTitle.trim() || 'Untitled document'
  const roleLabel = INVITE_ROLE_LABELS[params.role]
  const subject = params.isDirectGrant
    ? `${inviter} shared "${title}" with you`
    : `${inviter} invited you to "${title}"`
  const ctaLabel = params.isDirectGrant ? 'Open document' : 'Accept invitation'
  const expiresDays = params.isDirectGrant ? undefined : (params.expiresDays ?? 14)
  const cleanNote = (params.note || '').trim()
  const baseUrl = resolveAppUrl(params.appUrl)
  const safeActionUrl = safeHttpUrl(params.actionUrl) ?? baseUrl
  const preheader = cleanNote
    ? `${roleLabel} — "${truncate(cleanNote, 100)}"`
    : `${roleLabel} on ${title}`
  const footerReason = `You received this email because ${inviter} shared "${title}" with you on ${APP_NAME}.`

  return {
    inviter,
    title,
    roleLabel,
    subject,
    headline: subject,
    ctaLabel,
    expiresDays,
    cleanNote,
    baseUrl,
    safeActionUrl,
    preheader,
    footerReason
  }
}

function renderTransactionalCard(
  template: string,
  bodyData: Record<string, unknown>,
  params: { supabaseUrl?: string; year?: number },
  meta: {
    baseUrl: string
    subject: string
    preheader: string
    headerMeta: string
    footerReason: string
  }
): string {
  return renderWithLayout(template, bodyData, adminFooterHtml(meta.baseUrl), {
    frame: 'card',
    appUrl: meta.baseUrl,
    supabaseUrl: params.supabaseUrl,
    year: params.year,
    title: meta.subject,
    preheader: meta.preheader,
    headerMeta: meta.headerMeta,
    footerReason: meta.footerReason
  })
}

export function renderDocumentInviteHtml(
  params: DocumentInviteEmailParams,
  view: NormalizedDocumentInviteView = resolveDocumentInviteView(params)
): string {
  const { appUrl: _appUrl, supabaseUrl, year, ...rest } = params
  return renderTransactionalCard(
    'document-invite',
    {
      ...rest,
      inviterName: view.inviter,
      documentTitle: view.title,
      actionUrl: view.safeActionUrl,
      note: view.cleanNote || undefined,
      roleLabel: view.roleLabel,
      headline: view.headline,
      ctaLabel: view.ctaLabel,
      expiresDays: view.expiresDays
    },
    { supabaseUrl, year },
    { ...view, headerMeta: params.isDirectGrant ? 'Document shared' : 'Invitation' }
  )
}

/** Normalizes access-request manager email fields once for HTML and plain text. */
export function resolveAccessRequestView(
  params: AccessRequestEmailParams
): NormalizedAccessRequestView {
  const requester = params.requesterName.trim() || 'Someone'
  const requesterEmail = params.requesterEmail?.trim() || undefined
  const title = params.documentTitle.trim() || 'Untitled document'
  const roleLabel = INVITE_ROLE_LABELS[params.requestedRole]
  const subject = `${requester} requested ${params.requestedRole} access to "${title}"`
  const cleanNote = (params.note || '').trim()
  const baseUrl = resolveAppUrl(params.appUrl)
  const safeActionUrl = safeHttpUrl(params.actionUrl) ?? baseUrl
  const preheader = cleanNote
    ? `${roleLabel} — "${truncate(cleanNote, 100)}"`
    : `${requester} asked for ${roleLabel} on ${title}`
  const footerReason = `You received this email because you manage access to "${title}" on ${APP_NAME}.`

  return {
    requester,
    requesterEmail,
    title,
    roleLabel,
    subject,
    headline: subject,
    ctaLabel: 'Review request',
    cleanNote,
    baseUrl,
    safeActionUrl,
    preheader,
    footerReason
  }
}

export function renderAccessRequestHtml(
  params: AccessRequestEmailParams,
  view: NormalizedAccessRequestView = resolveAccessRequestView(params)
): string {
  return renderTransactionalCard(
    'access-request',
    {
      requesterName: view.requester,
      requesterEmail: view.requesterEmail,
      requesterAvatarUrl: params.requesterAvatarUrl,
      documentTitle: view.title,
      actionUrl: view.safeActionUrl,
      note: view.cleanNote || undefined,
      roleLabel: view.roleLabel,
      headline: view.headline,
      ctaLabel: view.ctaLabel
    },
    params,
    { ...view, headerMeta: 'Access request' }
  )
}

/** Normalizes access-request approved or declined email fields once for HTML and plain text. */
export function resolveAccessRequestOutcomeView(
  params: AccessRequestOutcomeEmailParams
): NormalizedAccessRequestOutcomeView {
  const responder = params.responderName?.trim() || undefined
  const title = params.documentTitle.trim() || 'Untitled document'
  const baseUrl = resolveAppUrl(params.appUrl)

  if (params.outcome === 'approved') {
    const roleLabel = INVITE_ROLE_LABELS[params.grantedRole]
    const subject = responder
      ? `${responder} approved your access to "${title}"`
      : `Your access to "${title}" was approved`
    const safeActionUrl = safeHttpUrl(params.actionUrl) ?? baseUrl
    return {
      outcome: 'approved',
      responder,
      title,
      roleLabel,
      subject,
      headline: subject,
      detail: undefined,
      ctaLabel: 'Open document',
      safeActionUrl,
      baseUrl,
      preheader: `${roleLabel} on ${title}`,
      headerMeta: 'Access approved',
      footerReason: `You received this email because your access request for "${title}" was approved on ${APP_NAME}.`
    }
  }

  const subject = `Your access request for "${title}" was declined`
  const days =
    typeof params.cooldownDays === 'number' && params.cooldownDays > 0
      ? Math.round(params.cooldownDays)
      : undefined
  const detail = days
    ? `You can request access again in ${days} ${days === 1 ? 'day' : 'days'}.`
    : 'A document manager declined your request.'
  const safeActionUrl = safeHttpUrl(params.actionUrl)

  return {
    outcome: 'declined',
    responder,
    title,
    roleLabel: undefined,
    subject,
    headline: subject,
    detail,
    ctaLabel: safeActionUrl ? 'Open document' : undefined,
    safeActionUrl,
    baseUrl,
    preheader: detail,
    headerMeta: 'Access request',
    footerReason: `You received this email because you requested access to "${title}" on ${APP_NAME}.`
  }
}

export function renderAccessRequestOutcomeHtml(
  params: AccessRequestOutcomeEmailParams,
  view: NormalizedAccessRequestOutcomeView = resolveAccessRequestOutcomeView(params)
): string {
  return renderTransactionalCard(
    'access-request-outcome',
    {
      responderName: view.responder,
      responderAvatarUrl: params.responderAvatarUrl,
      headline: view.headline,
      roleLabel: view.roleLabel,
      detail: view.detail,
      ctaLabel: view.ctaLabel,
      actionUrl: view.safeActionUrl
    },
    params,
    view
  )
}

/** Normalizes ownership-transfer request email fields once for HTML and plain text. */
export function resolveOwnershipTransferView(
  params: OwnershipTransferEmailParams
): NormalizedOwnershipTransferView {
  const fromOwner = params.fromOwnerName.trim() || 'Someone'
  const title = params.documentTitle.trim() || 'Untitled document'
  const subject = `${fromOwner} wants to transfer ownership of "${title}" to you`
  const detail = `${fromOwner} stays the owner until you accept, then keeps Full access.`
  const recipientEmail = params.recipientEmail?.trim() || undefined
  const expiresDays =
    typeof params.expiresDays === 'number' && params.expiresDays > 0
      ? Math.round(params.expiresDays)
      : 7
  const baseUrl = resolveAppUrl(params.appUrl)
  const safeActionUrl = safeHttpUrl(params.actionUrl) ?? baseUrl

  return {
    fromOwner,
    title,
    subject,
    headline: subject,
    detail,
    recipientEmail,
    ctaLabel: 'Review transfer',
    expiresDays,
    baseUrl,
    safeActionUrl,
    preheader: detail,
    footerReason: `You received this email because ${fromOwner} offered to transfer ownership of "${title}" to you on ${APP_NAME}.`
  }
}

export function renderOwnershipTransferHtml(
  params: OwnershipTransferEmailParams,
  view: NormalizedOwnershipTransferView = resolveOwnershipTransferView(params)
): string {
  return renderTransactionalCard(
    'ownership-transfer',
    {
      fromOwnerName: view.fromOwner,
      fromOwnerAvatarUrl: params.fromOwnerAvatarUrl,
      headline: view.headline,
      detail: view.detail,
      recipientEmail: view.recipientEmail,
      ctaLabel: view.ctaLabel,
      actionUrl: view.safeActionUrl,
      expiresDays: view.expiresDays
    },
    params,
    { ...view, headerMeta: 'Ownership transfer' }
  )
}

/** Normalizes ownership-transfer status (accepted, declined, cancelled) fields for HTML and text. */
export function resolveOwnershipTransferStatusView(
  params: OwnershipTransferStatusEmailParams
): NormalizedOwnershipTransferStatusView {
  const actor = params.actorName.trim() || 'Someone'
  const title = params.documentTitle.trim() || 'Untitled document'
  const baseUrl = resolveAppUrl(params.appUrl)
  const safeActionUrl = safeHttpUrl(params.actionUrl)

  if (params.status === 'accepted') {
    const subject = `${actor} accepted ownership of "${title}"`
    const detail = `You now have Full access to "${title}".`
    return {
      status: 'accepted',
      actor,
      title,
      subject,
      headline: subject,
      detail,
      ctaLabel: safeActionUrl ? 'Open document' : undefined,
      safeActionUrl,
      baseUrl,
      preheader: detail,
      headerMeta: 'Ownership transferred',
      footerReason: `You received this email because you transferred ownership of "${title}" on ${APP_NAME}.`
    }
  }

  if (params.status === 'declined') {
    const subject = `${actor} declined ownership of "${title}"`
    const detail = `You remain the owner of "${title}".`
    return {
      status: 'declined',
      actor,
      title,
      subject,
      headline: subject,
      detail,
      ctaLabel: safeActionUrl ? 'Open document' : undefined,
      safeActionUrl,
      baseUrl,
      preheader: detail,
      headerMeta: 'Ownership transfer',
      footerReason: `You received this email because you offered to transfer ownership of "${title}" on ${APP_NAME}.`
    }
  }

  const subject = `${actor} cancelled the ownership transfer for "${title}"`
  const detail = 'This transfer offer is no longer active. No action is needed.'
  return {
    status: 'cancelled',
    actor,
    title,
    subject,
    headline: subject,
    detail,
    ctaLabel: safeActionUrl ? 'Open document' : undefined,
    safeActionUrl,
    baseUrl,
    preheader: detail,
    headerMeta: 'Ownership transfer',
    footerReason: `You received this email because an ownership transfer for "${title}" was cancelled on ${APP_NAME}.`
  }
}

export function renderOwnershipTransferStatusHtml(
  params: OwnershipTransferStatusEmailParams,
  view: NormalizedOwnershipTransferStatusView = resolveOwnershipTransferStatusView(params)
): string {
  return renderTransactionalCard(
    'ownership-transfer-status',
    {
      actorName: view.actor,
      actorAvatarUrl: params.actorAvatarUrl,
      headline: view.headline,
      detail: view.detail,
      ctaLabel: view.ctaLabel,
      actionUrl: view.safeActionUrl
    },
    params,
    view
  )
}

/** Unified card-frame HTML for the admin Email setup test send. */
export function renderTestEmail(params: { appUrl?: string; year?: number } = {}): string {
  const resolvedAppUrl = resolveAppUrl(params.appUrl)
  const bodyHtml = [
    `<h1 class="dp-text" style="margin: 0 0 8px; color: ${COLORS.text}; font-size: 20px; line-height: 28px; font-weight: 600;">Email delivery is working</h1>`,
    `<p class="dp-muted" style="margin: 0; color: ${COLORS.textMuted}; font-size: 14.5px; line-height: 22px;">This test email came from the admin Email setup page. Email delivery works.</p>`
  ].join('\n')
  return wrapInLayout(bodyHtml, adminFooterHtml(resolvedAppUrl), {
    frame: 'card',
    appUrl: resolvedAppUrl,
    year: params.year,
    title: `${APP_NAME} test email`,
    preheader: 'This test email came from the admin Email setup page.',
    headerTag: 'Test email',
    footerReason: 'Sent from the admin Email setup page.'
  })
}

/** Standalone HTML page — no email base layout. */
export function renderUnsubscribePage(params: {
  title: string
  message: string
  email?: string
  showHomeLink?: boolean
  /** Renders the Unsubscribe form, which posts back to the page's own URL. */
  confirm?: boolean
  /** Custom primary button label for the confirm form. Defaults to "Unsubscribe". */
  confirmLabel?: string
  /** Optional warning box shown on the confirm form (e.g. weekly chat-batching warning). */
  warning?: string
  /** Short-lived signed token (15 min TTL) that renders a one-click Undo form after POST confirmation. */
  undoToken?: string
  appUrl?: string
}): string {
  const resolvedAppUrl = resolveAppUrl(params.appUrl)
  // A server-rendered twin of the webapp PageCard (design-system.md §PageCard).
  return eta.render(
    'unsubscribe',
    baseData(
      {
        title: params.title,
        message: params.message,
        email: params.email,
        manageUrl: `${resolvedAppUrl}/#settings?tab=notifications`,
        homeUrl: params.showHomeLink ? resolvedAppUrl : undefined,
        confirm: params.confirm,
        confirmLabel: params.confirmLabel || 'Unsubscribe',
        warning: params.warning,
        undoToken: params.undoToken,
        undoActionUrl: params.undoToken
          ? `?token=${encodeURIComponent(params.undoToken)}`
          : undefined
      },
      resolvedAppUrl
    )
  )
}

/** Takes a raw `string`, not `NotificationType`: it reads database text and answers for anything. */
export function getEmailSubject(type: string, senderName: string, documentName?: string): string {
  const name = senderName || 'Someone'
  const doc = documentName?.trim()

  switch (type) {
    case 'mention':
      return doc ? `${name} mentioned you in ${doc}` : `${name} mentioned you`
    case 'reply':
      return doc ? `${name} replied to your message in ${doc}` : `${name} replied to your message`
    case 'reaction':
      return doc ? `${name} reacted to your message in ${doc}` : `${name} reacted to your message`
    case 'thread_message':
      return doc ? `${name} replied in a thread in ${doc}` : `${name} replied in a thread`
    case 'message':
      return doc ? `${name} sent a message in ${doc}` : `${name} sent a message`
    case 'channel_event':
      return doc ? `${name} made an announcement in ${doc}` : `${name} made an announcement`
    // A content change has no single sender, so this case names no person.
    case 'content_change':
      return doc ? `${doc} changed` : 'A document you follow changed'
    default:
      return doc ? `New notification in ${doc}` : 'New notification'
  }
}

/** One-click List-Unsubscribe headers per RFC 8058. */
export function buildListUnsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
  }
}
