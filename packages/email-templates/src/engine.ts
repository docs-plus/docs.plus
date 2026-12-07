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
  safeHttpUrl,
  templateHelpers,
  truncate
} from './helpers'
import { APP_NAME, COLORS, LEGAL_REASON, resolveAppUrl } from './tokens'
import type {
  DigestDocument,
  DocumentInviteEmailParams,
  InviteEmailRole,
  NormalizedDocumentInviteView,
  NotificationType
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
  return compactEmailHtml(
    eta.render(
      'base',
      baseData(
        {
          body: bodyHtml,
          footerHtml,
          frame,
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

  return renderWithLayout(
    'notification',
    { ...rest, notificationType, subject },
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
  const preheader = `Created by ${params.creatorName}${params.creatorEmail ? ` (${params.creatorEmail})` : ''}`
  return renderWithLayout('new-document', rest, adminFooterHtml(resolvedAppUrl), {
    frame: 'card',
    appUrl: resolvedAppUrl,
    supabaseUrl,
    year,
    title: `New document: ${params.documentName}`,
    preheader,
    headerTag: 'Admin alert',
    footerReason:
      'Operational admin alert · Recipient list comes from EMAIL_NOTIFICATION_RECIPIENTS.'
  })
}

const INVITE_ROLE_LABELS: Record<InviteEmailRole, string> = {
  full: 'Full access',
  edit: 'Can edit',
  comment: 'Can comment',
  view: 'Can view'
}

export function inviteRoleLabel(role: InviteEmailRole): string {
  return INVITE_ROLE_LABELS[role]
}

export function buildDocumentInviteSubject(params: {
  inviterName: string
  documentTitle: string
  isDirectGrant?: boolean
}): string {
  const inviter = params.inviterName.trim() || 'Someone'
  const title = params.documentTitle.trim() || 'Untitled document'
  return params.isDirectGrant
    ? `${inviter} shared "${title}" with you`
    : `${inviter} invited you to "${title}"`
}

/** Normalizes invite email fields once so HTML and plain-text copies never drift. */
export function resolveDocumentInviteView(
  params: DocumentInviteEmailParams
): NormalizedDocumentInviteView {
  const inviter = params.inviterName.trim() || 'Someone'
  const title = params.documentTitle.trim() || 'Untitled document'
  const roleLabel = inviteRoleLabel(params.role)
  const subject = buildDocumentInviteSubject({
    inviterName: inviter,
    documentTitle: title,
    isDirectGrant: params.isDirectGrant
  })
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

export function renderDocumentInviteHtml(
  params: DocumentInviteEmailParams,
  view: NormalizedDocumentInviteView = resolveDocumentInviteView(params)
): string {
  const { appUrl: _appUrl, supabaseUrl, year, ...rest } = params

  return renderWithLayout(
    'document-invite',
    {
      ...rest,
      inviterName: view.inviter,
      documentTitle: view.title,
      note: view.cleanNote || undefined,
      roleLabel: view.roleLabel,
      headline: view.headline,
      ctaLabel: view.ctaLabel,
      expiresDays: view.expiresDays
    },
    adminFooterHtml(view.baseUrl),
    {
      frame: 'card',
      appUrl: view.baseUrl,
      supabaseUrl,
      year,
      title: view.subject,
      preheader: view.preheader,
      headerMeta: params.isDirectGrant ? 'Document shared' : 'Invitation',
      footerReason: view.footerReason
    }
  )
}

export function renderDocumentInviteEmail(params: DocumentInviteEmailParams): string {
  return renderDocumentInviteHtml(params)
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
