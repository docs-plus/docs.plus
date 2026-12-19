/**
 * Plain-text twins of the `.eta` bodies. They live beside the HTML they mirror
 * so both surfaces reach one helper rather than a copy, and so the digest count
 * and its plural rule are resolved once instead of once per surface.
 */

import { type DigestFitParams, fitDigestDocumentsCore } from './digestFit'
import { type DigestBlock, walkDigest } from './digestWalk'
import {
  getEmailSubject,
  renderAccessRequestHtml,
  renderAccessRequestOutcomeHtml,
  renderDigestEmail,
  renderDocumentInviteHtml,
  renderOwnershipTransferHtml,
  renderOwnershipTransferStatusHtml,
  resolveAccessRequestOutcomeView,
  resolveAccessRequestView,
  resolveDocumentInviteView,
  resolveOwnershipTransferStatusView,
  resolveOwnershipTransferView
} from './engine'
import {
  DIGEST_PREVIEW_CHARS,
  type EmailFooter,
  footerLinksText,
  needsRunSpace,
  safeHttpUrl,
  splitRunGroups,
  truncate
} from './helpers'
import { LEGAL_OPERATOR, LEGAL_POSTAL_ADDRESS, LEGAL_REASON, resolveAppUrl } from './tokens'
import type {
  AccessRequestEmailParams,
  AccessRequestOutcomeEmailParams,
  DigestChangeRun,
  DigestDocument,
  DigestFrequency,
  DocumentInviteEmail,
  DocumentInviteEmailParams,
  NotificationType,
  OwnershipTransferEmailParams,
  OwnershipTransferStatusEmailParams,
  RenderedEmail
} from './types'

// Plain text has no colour, so markers keep removed and added words apart.
function markRun(kind: 'added' | 'removed', text: string): string {
  return kind === 'removed' ? `[-${text}-]` : `{+${text}+}`
}

function paintInlineGroup(group: readonly DigestChangeRun[]): string {
  let text = ''
  for (let i = 0; i < group.length; i++) {
    const run = group[i]!
    if (needsRunSpace(group[i - 1], run)) text += ' '
    text += run.kind === 'removed' || run.kind === 'added' ? markRun(run.kind, run.text) : run.text
  }
  return text
}

function paintRuns(runs: readonly DigestChangeRun[], mode: 'diff' | 'added' | 'removed'): string {
  const groups = splitRunGroups(runs)
  if (groups.length === 0) return ''
  if (mode === 'added' || mode === 'removed') {
    const prefix = mode === 'added' ? '+ ' : '- '
    return groups.map((group) => `      ${prefix}${group.map((r) => r.text).join('')}`).join('\n')
  }
  return groups.map((group) => `      ${paintInlineGroup(group)}`).join('\n      …\n')
}

export function buildNotificationEmailText(params: {
  recipientName: string
  senderName: string
  notificationType: NotificationType
  messagePreview: string
  actionUrl: string
  documentName?: string
  channelName?: string
  footer?: EmailFooter
  appUrl?: string
}): string {
  const {
    recipientName,
    senderName,
    notificationType,
    messagePreview,
    actionUrl,
    documentName,
    channelName
  } = params
  const subject = getEmailSubject(notificationType, senderName)
  const context = [documentName, channelName ? `#${channelName}` : ''].filter(Boolean).join(' > ')
  const cleanPreview = (messagePreview || '').trim()
  const previewLine = cleanPreview ? `"${truncate(cleanPreview, 150)}"` : 'media'
  const baseUrl = resolveAppUrl(params.appUrl)
  const safeActionUrl = safeHttpUrl(actionUrl) ?? baseUrl

  return `
Hi ${recipientName || 'there'},

${context ? `In: ${context}\n` : ''}
${subject}

${previewLine}

View message: ${safeActionUrl}

---
${footerLinksText(params.footer, params.appUrl)}

${LEGAL_REASON}
${LEGAL_OPERATOR}, ${LEGAL_POSTAL_ADDRESS}
Privacy: ${baseUrl}/privacy
`.trim()
}

function withTransactionalFooter(
  lines: string[],
  view: { footerReason: string; baseUrl: string }
): string {
  return [
    ...lines,
    '',
    '---',
    view.footerReason,
    `${LEGAL_OPERATOR}, ${LEGAL_POSTAL_ADDRESS}`,
    `Privacy: ${view.baseUrl}/privacy`
  ].join('\n')
}

/** Builds HTML, plain text, and subject for a document invitation or instant share email. */
export function buildDocumentInviteEmail(params: DocumentInviteEmailParams): DocumentInviteEmail {
  const view = resolveDocumentInviteView(params)
  const html = renderDocumentInviteHtml(params, view)
  const text = withTransactionalFooter(
    [
      view.subject,
      '',
      `Access level: ${view.roleLabel}`,
      ...(view.cleanNote ? ['', `"${truncate(view.cleanNote, 500)}"`] : []),
      '',
      `${view.ctaLabel}: ${view.safeActionUrl}`,
      ...(view.expiresDays
        ? [
            '',
            `This invitation expires in ${view.expiresDays} ${view.expiresDays === 1 ? 'day' : 'days'}.`
          ]
        : [])
    ],
    view
  )

  return { subject: view.subject, html, text }
}

/** Builds HTML, plain text, and subject for a manager access-request email. */
export function buildAccessRequestEmail(params: AccessRequestEmailParams): RenderedEmail {
  const view = resolveAccessRequestView(params)
  const html = renderAccessRequestHtml(params, view)
  const text = withTransactionalFooter(
    [
      view.subject,
      ...(view.requesterEmail ? [`From: ${view.requester} (${view.requesterEmail})`] : []),
      '',
      `Requested access: ${view.roleLabel}`,
      ...(view.cleanNote ? ['', `"${truncate(view.cleanNote, 500)}"`] : []),
      '',
      `${view.ctaLabel}: ${view.safeActionUrl}`
    ],
    view
  )

  return { subject: view.subject, html, text }
}

/** Builds HTML, plain text, and subject for an approved or declined access request. */
export function buildAccessRequestOutcomeEmail(
  params: AccessRequestOutcomeEmailParams
): RenderedEmail {
  const view = resolveAccessRequestOutcomeView(params)
  const html = renderAccessRequestOutcomeHtml(params, view)
  const text = withTransactionalFooter(
    [
      view.subject,
      '',
      ...(view.roleLabel ? [`Access level: ${view.roleLabel}`] : []),
      ...(view.detail ? [view.detail] : []),
      ...(view.ctaLabel && view.safeActionUrl
        ? ['', `${view.ctaLabel}: ${view.safeActionUrl}`]
        : [])
    ],
    view
  )

  return { subject: view.subject, html, text }
}

/** Builds HTML, plain text, and subject for an ownership-transfer offer email. */
export function buildOwnershipTransferEmail(params: OwnershipTransferEmailParams): RenderedEmail {
  const view = resolveOwnershipTransferView(params)
  const html = renderOwnershipTransferHtml(params, view)
  const text = withTransactionalFooter(
    [
      view.subject,
      '',
      view.detail,
      ...(view.recipientEmail ? [`Sign in with ${view.recipientEmail} to accept or decline.`] : []),
      '',
      `${view.ctaLabel}: ${view.safeActionUrl}`,
      '',
      `This transfer offer expires in ${view.expiresDays} ${view.expiresDays === 1 ? 'day' : 'days'}.`
    ],
    view
  )

  return { subject: view.subject, html, text }
}

/** Builds HTML, plain text, and subject for accepted, declined, or cancelled transfer emails. */
export function buildOwnershipTransferStatusEmail(
  params: OwnershipTransferStatusEmailParams
): RenderedEmail {
  const view = resolveOwnershipTransferStatusView(params)
  const html = renderOwnershipTransferStatusHtml(params, view)
  const text = withTransactionalFooter(
    [
      view.subject,
      '',
      view.detail,
      ...(view.ctaLabel && view.safeActionUrl
        ? ['', `${view.ctaLabel}: ${view.safeActionUrl}`]
        : [])
    ],
    view
  )

  return { subject: view.subject, html, text }
}

export function buildNewDocumentEmailText(params: {
  documentName: string
  documentUrl: string
  creatorName: string
  creatorEmail?: string
  slug: string
  documentId: string
  createdAt: string
}): string {
  const { documentName, documentUrl, creatorName, creatorEmail, slug, documentId, createdAt } =
    params
  const safeDocUrl = safeHttpUrl(documentUrl) ?? resolveAppUrl()

  return `
New document created

Created by: ${creatorName}${creatorEmail ? ` (${creatorEmail})` : ''}

Pad title: ${documentName}
Slug: ${slug}
Document ID: ${documentId}
Created: ${createdAt}

Open document: ${safeDocUrl}

---
Operational admin alert from docs.plus
`.trim()
}

function paintDigestBlock(block: DigestBlock): string {
  switch (block.kind) {
    case 'sheet':
      return `${block.name}\n${block.url}`
    case 'heading': {
      const title = block.previousText
        ? `${markRun('removed', block.previousText)} → ${markRun('added', block.text)}`
        : block.text
      const meta: string[] = []
      if (block.badge) meta.push(block.badge.label)
      if (block.wordCount) meta.push(block.wordCount === 1 ? '1 word' : `${block.wordCount} words`)
      const suffix = meta.length > 0 ? ` (${meta.join(', ')})` : ''
      return `    ${title}${suffix}\n      ${block.url}`
    }
    case 'note':
      return `      ${block.text}`
    case 'notice':
      return `      ${block.notice.sender_name}: ${truncate(block.notice.message_preview, DIGEST_PREVIEW_CHARS)}\n      ${block.notice.action_url}`
    case 'runs':
      return paintRuns(block.runs, block.mode)
    case 'more':
      return `      +${block.count} more in this channel`
    case 'status': {
      const parts: string[] = []
      if (block.line) parts.push(`  ${block.line}`)
      if (block.reviewChangesUrl) parts.push(`  Review changes: ${block.reviewChangesUrl}`)
      return parts.join('\n')
    }
    case 'home':
      return block.url
    default: {
      const unseen: never = block
      return unseen
    }
  }
}

function buildDigestEmailText(
  blocks: readonly DigestBlock[],
  footer?: EmailFooter,
  appUrl?: string
): string {
  const body = blocks.map(paintDigestBlock).filter(Boolean).join('\n')
  const baseUrl = resolveAppUrl(appUrl)
  return `${body}\n---\n${footerLinksText(footer, appUrl)}\n\n${LEGAL_REASON}\n${LEGAL_OPERATOR}, ${LEGAL_POSTAL_ADDRESS}\nPrivacy: ${baseUrl}/privacy`.trim()
}

/** Counts edited sections separately from chat notices for subjects. */
export function buildDigestSubject(
  documents: ReadonlyArray<DigestDocument>,
  frequency: DigestFrequency
): string {
  if (documents.length === 0) {
    return `Your ${frequency} digest`
  }

  let editedSections = 0
  let unresolvedChanges = 0
  let chatNotices = 0

  for (const doc of documents) {
    for (const ch of doc.channels) {
      chatNotices += ch.notifications.length
    }
    if (doc.content_changes) {
      const sections = doc.content_changes.sections ?? []
      let docEdited = 0
      for (const s of sections) {
        chatNotices += s.chats?.length ?? 0
        if (s.status !== 'unchanged') docEdited++
      }
      if (docEdited > 0) editedSections += docEdited
      else if (sections.length === 0) unresolvedChanges++
    }
  }

  const parts: string[] = []
  if (editedSections > 0) {
    parts.push(`${editedSections} ${editedSections === 1 ? 'section' : 'sections'} changed`)
  } else if (unresolvedChanges > 0) {
    parts.push(documents.length === 1 ? 'document updated' : 'documents updated')
  }
  if (chatNotices > 0) {
    parts.push(`${chatNotices} ${chatNotices === 1 ? 'message' : 'messages'}`)
  }
  const detail = parts.join(', ')

  if (documents.length === 1) {
    const title = documents[0]!.name
    return detail ? `${title} — ${detail}` : `${title} — ${frequency} digest`
  }

  return detail
    ? `Your ${frequency} digest — ${documents.length} documents (${detail})`
    : `Your ${frequency} digest — ${documents.length} documents`
}

export function buildDigestPreheader(documents: ReadonlyArray<DigestDocument>): string {
  if (documents.length === 0) return ''
  if (documents.length > 1) {
    const names = documents.slice(0, 3).map((d) => d.name)
    const rest = documents.length - names.length
    return rest > 0 ? `${names.join(', ')}, and ${rest} more` : names.join(', ')
  }
  const doc = documents[0]!
  const highlights: string[] = []
  for (const section of doc.content_changes?.sections ?? []) {
    const trimmed = section.text.trim()
    if (section.status !== 'unchanged' && trimmed) {
      highlights.push(trimmed)
      if (highlights.length >= 2) break
    }
  }
  const firstNotice =
    doc.content_changes?.sections?.flatMap((s) => s.chats ?? [])[0] ??
    doc.channels.flatMap((c) => c.notifications)[0]
  if (firstNotice) {
    const preview = firstNotice.message_preview.trim() || 'media'
    highlights.push(`${firstNotice.sender_name}: ${truncate(preview, 60)}`)
  }
  if (highlights.length === 0) return `Updates in ${doc.name}`
  return truncate(highlights.join(' · '), 120)
}

export type { DigestFitParams }

export interface BuildDigestParams extends DigestFitParams {
  /**
   * When set, shrinks digest HTML within `maxBytes` (12% QP headroom, <=9 renders)
   * and reuses the winning `PreparedDigest` directly — 1 render on happy path, 0 trailing re-render.
   * Omit for legacy pre-deploy jobs already fitted before enqueue.
   */
  maxBytes?: number
}

export interface DigestEmail {
  subject: string
  html: string
  text: string
}

export interface PreparedDigest {
  subject: string
  blocks: DigestBlock[]
  html: string
}

/** Package-internal HTML-only pipeline shared by `buildDigestEmail` and `fitDigestDocuments`. */
export function prepareDigest(params: DigestFitParams): PreparedDigest {
  const subject = buildDigestSubject(params.documents, params.frequency)
  const preheader = buildDigestPreheader(params.documents)
  const blocks = walkDigest({
    documents: params.documents,
    frequency: params.frequency,
    periodEnd: params.periodEnd,
    recipientName: params.recipientName,
    recipientAvatarUrl: params.recipientAvatarUrl,
    appUrl: params.appUrl
  })
  const html = renderDigestEmail({
    blocks,
    footer: params.footer,
    appUrl: params.appUrl,
    supabaseUrl: params.supabaseUrl,
    year: params.year,
    title: subject,
    preheader
  })
  return { subject, blocks, html }
}

/**
 * Shrink a digest until the HTML fits (reserving 12% quoted-printable headroom)
 * in at most 9 HTML-only renders. Oldest chats go first, then passage cuts.
 * A heading that changed is never removed.
 */
export function fitDigestDocuments(params: DigestFitParams, maxBytes: number): DigestDocument[] {
  return fitDigestDocumentsCore(params, maxBytes, (documents) =>
    prepareDigest({ ...params, documents })
  ).documents
}

/**
 * The one entry point for a digest. The item count and its plural rule resolve
 * here, so the subject and the two bodies cannot disagree about how much the
 * mail carries, and no caller copies the payload field by field.
 */
export function buildDigestEmail(params: BuildDigestParams): DigestEmail {
  const { maxBytes, ...fitParams } = params
  const { subject, blocks, html } =
    maxBytes !== undefined && Number.isFinite(maxBytes) && maxBytes > 0
      ? fitDigestDocumentsCore(fitParams, maxBytes, (documents) =>
          prepareDigest({ ...fitParams, documents })
        ).prepared
      : prepareDigest(fitParams)
  return {
    subject,
    html,
    text: buildDigestEmailText(blocks, params.footer, params.appUrl)
  }
}
