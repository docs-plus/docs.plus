/**
 * Pure synchronous Change digest model: visibility filtering, document building,
 * adaptive grouping, mail planning, section placement, and send-time reconciliation.
 */

import { countDocumentItems } from '@docs.plus/email-templates'
import { resolveUserAvatarUrl } from '@docs.plus/pad-url'

import type { ComputeFailureReason, SectionNode } from '../../modules/document-changes'
import { parseCardData } from '../../modules/social-card/domain/storedData'
import type {
  DigestChangedSection,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  DigestEmailRequest,
  NotificationType
} from '../../types/email.types'
import { clampChangeWindowStart, parseLastVisitStamp } from '../changeWindow'
import { openableSlug, padLink, type PadLinkRow } from '../padLink'
import { sanitizePlainText } from '../sanitizePlainText'
import { RAW_OR_HYPHENATED_UUID_PATTERN } from '../uuid'

const DAY_MS = 24 * 60 * 60 * 1000
const CARRIER_MARGIN_MS = 60 * 1000

/** notification_category value written by notify_document_content_change. */
export const CONTENT_CHANGE_TYPE = 'content_change'

/** Shared skip reason when a document is private, trashed, or missing for a reader. */
export const DOC_NOT_OPENABLE_REASON = 'Document not openable by the reader'

/** Adaptive `'auto'` sends per-doc mails for 1–2 docs and combines 3+ docs. */
export type DigestGrouping = 'auto' | 'document' | 'aggregate'

/** The human fields behind a documentId. `workspaces` holds none of them. */
export interface DigestDocumentMeta {
  title: string | null
  slug: string
  cardData?: unknown
  headBytes?: number
}

/** Transient compute refusals that defer pgmq delivery instead of dropping changes. */
export type TransientComputeFailure = 'busy' | 'anchor-missing'

/** Raw notification row from SQL `compile_digest_emails`. */
export interface DigestRawNotification {
  queue_id?: string
  notification_type: string
  sender_name: string
  sender_id?: string | null
  sender_avatar_url: string | null
  sender_avatar_updated_at?: string | null
  message_preview: string
  channel_id: string | null
  heading_id?: string | null
  channel_name: string
  /** `channels.workspace_id`, the exact-case documentId; null when the channel row is gone. */
  workspace_id: string | null
  created_at: string
  baseline_at?: string | null
}

export interface DocumentQueueIds {
  changeQueueIds: string[]
  chatQueueIds: string[]
}

export interface BuiltDigest {
  documents: DigestDocument[]
  /** Per-document email_queue ids split by change vs chat. Null when any row lacks `queue_id`. */
  queueIdsByDocument: Map<string, DocumentQueueIds> | null
  /** Latest valid frozen `baseline_at` per documentId from `content_change` carriers. */
  baselineByDocument: Map<string, Date>
}

export interface PlannedDigestMail {
  documents: DigestDocument[]
  queueIds: string[]
  queueIdsByDoc?: Record<string, string[]>
}

export interface SendTimeRecipient {
  deleted_at: string | null
  notification_preferences: Record<string, unknown> | null
}

export interface DigestAccessReconciliation {
  allowedDocuments: DigestDocument[]
  keptQueueIds: string[]
  droppedQueueIds: string[]
  keptQueueIdsByDoc: Record<string, string[]> | undefined
}

/** Maps raw SQL `notifications.type` strings onto the known union (fallback `'message'`). */
export function normaliseNotificationType(raw: string | null | undefined): NotificationType {
  switch (raw) {
    case 'mention':
    case 'reply':
    case 'reaction':
    case 'message':
    case 'thread_message':
    case 'channel_event':
    case 'content_change':
      return raw
    default:
      return 'message'
  }
}

export const normaliseDigestFrequency = (raw: string | undefined): 'daily' | 'weekly' =>
  raw === 'weekly' ? 'weekly' : 'daily'

export const isTransientComputeFailure = (
  reason: ComputeFailureReason
): reason is TransientComputeFailure => reason === 'busy' || reason === 'anchor-missing'

/** Anchors job timestamps to `enqueuedAt` so redeliveries preserve deterministic dedupe. */
export function resolveAnchorDate(enqueuedAt: string | undefined, now: () => number): Date {
  const parsed = enqueuedAt ? Date.parse(enqueuedAt) : Number.NaN
  return Number.isNaN(parsed) ? new Date(now()) : new Date(parsed)
}

export const latestDate = (a: Date | null | undefined, b: Date | null | undefined): Date | null =>
  a && b ? (a.getTime() >= b.getTime() ? a : b) : (a ?? b ?? null)

export function reviewChangesUrlFor(docUrl: string, sinceIso?: string | null): string {
  const base = docUrl.split('#')[0]?.split('?')[0] ?? docUrl
  return sinceIso
    ? `${base}#history?compare=since&since=${encodeURIComponent(sinceIso)}`
    : `${base}#history?compare=since`
}

/** Single opt-out and erasure gate shared by send-time digest and notification checks. */
export function checkRecipientEmailEnabled(recipient: SendTimeRecipient | null): string | null {
  if (!recipient || recipient.deleted_at !== null) return 'Recipient erased or missing'
  const enabled = recipient.notification_preferences?.email_enabled
  return enabled === true || enabled === 'true' ? null : 'Email disabled by user'
}

/** Resolves a human heading or workspace-chat label from `cardData.outline` (zero Y.Doc decode). */
export function resolveHeadingLabel(
  cardData: unknown,
  documentId: string,
  headingId: string | null | undefined
): string | null {
  if (!headingId) return null
  if (headingId === documentId) return 'Workspace chat'

  const outline = parseCardData(cardData)?.outline ?? null
  if (!outline) return null
  if (outline.titleId && outline.titleId === headingId) return outline.title || 'Title'

  const item = outline.items.find((entry) => entry.id === headingId)
  if (item) return item.text
  return outline.truncated === true ? null : 'Removed section'
}

function resolveDigestChannelName(
  meta: DigestDocumentMeta,
  documentId: string,
  n: DigestRawNotification
): string {
  const fromOutline = resolveHeadingLabel(meta.cardData, documentId, n.heading_id ?? n.channel_id)
  if (fromOutline) return fromOutline

  const trimmed = (n.channel_name || '').trim()
  if (
    !trimmed ||
    RAW_OR_HYPHENATED_UUID_PATTERN.test(trimmed) ||
    trimmed === n.heading_id ||
    trimmed === n.channel_id
  ) {
    return 'Section'
  }
  return sanitizePlainText(trimmed, 80) || 'Section'
}

/** A heading channel's id is not the documentId (#402); a carrier's channel id is. */
export const digestDocumentId = (n: DigestRawNotification): string | null =>
  n.notification_type === CONTENT_CHANGE_TYPE ? n.channel_id || n.workspace_id : n.workspace_id

/**
 * Single visibility filter shared across enqueue planning and send-time checks.
 * Missing, trashed, or ungranted Invite only docs leave whole so private titles never leak.
 */
export function visibleDigestDocuments(
  rows: readonly PadLinkRow[],
  recipientId: string,
  now?: Date
): Map<string, DigestDocumentMeta> {
  const visible = new Map<string, DigestDocumentMeta>()
  for (const row of rows) {
    const slug = openableSlug(row, recipientId, now)
    if (!slug) continue
    visible.set(row.documentId, {
      title: row.title,
      slug,
      ...(row.cardData !== undefined ? { cardData: row.cardData } : {}),
      ...(row.headBytes !== undefined ? { headBytes: row.headBytes } : {})
    })
  }
  return visible
}

interface DigestDocAccumulator {
  meta: DigestDocumentMeta
  contentChanges?: DigestContentChanges
  baselineAt?: Date
  channels: Map<string, Omit<DigestChannel, 'url'>>
  changeQueueIds: string[]
  chatQueueIds: string[]
}

/**
 * Builds digest documents from openable pads using pad slugs (never `workspace_slug`).
 * Tracks `content_change` and chat queue IDs separately so stripped changes settle independently.
 */
export function buildDigestDocuments(
  notifications: readonly DigestRawNotification[],
  visible: Map<string, DigestDocumentMeta>,
  appUrl: string,
  supabaseUrl?: string
): BuiltDigest {
  const documents = new Map<string, DigestDocAccumulator>()

  for (const n of notifications) {
    const documentId = digestDocumentId(n)
    const meta = documentId ? visible.get(documentId) : undefined
    if (!documentId || !meta) continue

    let doc = documents.get(documentId)
    if (!doc) {
      doc = { meta, channels: new Map(), changeQueueIds: [], chatQueueIds: [] }
      documents.set(documentId, doc)
    }

    if (n.notification_type === CONTENT_CHANGE_TYPE) {
      if (n.queue_id) doc.changeQueueIds.push(n.queue_id)
      const parsedBaseline = parseLastVisitStamp(n.baseline_at)
      if (parsedBaseline) {
        doc.baselineAt = latestDate(doc.baselineAt, parsedBaseline) ?? parsedBaseline
      }
      // Parse rather than string-compare so varying offsets or bad rows never overwrite an earlier stamp.
      const since = doc.contentChanges?.since
      const incoming = Date.parse(n.created_at)
      const prior = since ? Date.parse(since) : NaN
      doc.contentChanges = {
        document_id: documentId,
        // A carrier time is not a Last left, so the email must not say "since you left".
        fromLastLeft: false,
        since:
          since && !Number.isNaN(prior) && (Number.isNaN(incoming) || prior <= incoming)
            ? since
            : n.created_at
      }
      continue
    }

    if (n.queue_id) doc.chatQueueIds.push(n.queue_id)
    const chKey = n.channel_id || 'general'
    let channel = doc.channels.get(chKey)
    if (!channel) {
      channel = {
        name: resolveDigestChannelName(meta, documentId, n),
        id: n.channel_id || '',
        heading_id: n.heading_id || undefined,
        notifications: []
      }
      doc.channels.set(chKey, channel)
    }

    const senderAvatarUrl = resolveUserAvatarUrl(
      {
        id: n.sender_id,
        avatarUrl: n.sender_avatar_url,
        avatarUpdatedAt: n.sender_avatar_updated_at
      },
      supabaseUrl
    )
    channel.notifications.push({
      type: normaliseNotificationType(n.notification_type),
      sender_name: n.sender_name,
      sender_avatar_url: senderAvatarUrl ?? undefined,
      message_preview: sanitizePlainText(n.message_preview, 200),
      action_url: '',
      created_at: n.created_at
    })
  }

  const built: DigestDocument[] = []
  const baselineByDocument = new Map<string, Date>()
  const perDocument = notifications.every((n) => n.queue_id)
  const queueIdsByDocument = perDocument ? new Map<string, DocumentQueueIds>() : null

  for (const [documentId, doc] of documents) {
    const { slug } = doc.meta
    const url = padLink(slug, { kind: 'document' }, appUrl)
    const channels = Array.from(doc.channels.values()).map((ch): DigestChannel => {
      const channelUrl = ch.id ? padLink(slug, { kind: 'chat', linkId: ch.id }, appUrl) : url
      return {
        ...ch,
        url: channelUrl,
        notifications: ch.notifications.map((item) => ({ ...item, action_url: channelUrl }))
      }
    })
    const content_changes = doc.contentChanges
    built.push({
      // A blank title falls through to the slug so raw IDs never appear.
      name: doc.meta.title?.trim() || slug,
      slug,
      url,
      workspace_id: documentId,
      channels,
      notificationsUrl: `${url}#notifications`,
      docUnreadCount: countDocumentItems({ channels, content_changes }),
      ...(content_changes
        ? {
            content_changes,
            reviewChangesUrl: reviewChangesUrlFor(url, doc.baselineAt?.toISOString())
          }
        : {})
    })
    if (doc.baselineAt) baselineByDocument.set(documentId, doc.baselineAt)
    if (queueIdsByDocument) {
      queueIdsByDocument.set(documentId, {
        changeQueueIds: doc.changeQueueIds,
        chatQueueIds: doc.chatQueueIds
      })
    }
  }

  return { documents: built, queueIdsByDocument, baselineByDocument }
}

export function groupDigestDocuments(
  documents: DigestDocument[],
  grouping: DigestGrouping = 'auto'
): DigestDocument[][] {
  if (documents.length <= 1 || grouping === 'aggregate') return [documents]
  if (grouping === 'auto' && documents.length >= 3) return [documents]
  return documents.map((document) => [document])
}

/** Plans grouped mails and leaves stripped or dropped queue IDs in `leftOver` for settlement. */
export function planDigestMails(
  documents: DigestDocument[],
  input: {
    grouping: DigestGrouping
    queueIds: readonly string[]
    queueIdsByDocument: ReadonlyMap<string, DocumentQueueIds> | null
  }
): { mails: PlannedDigestMail[]; leftOver: string[] } {
  const groups = groupDigestDocuments(documents, input.grouping)
  const { queueIdsByDocument } = input
  if (!queueIdsByDocument) {
    const shared = [...input.queueIds]
    return {
      mails: groups.map((group) => ({ documents: group, queueIds: shared })),
      leftOver: []
    }
  }

  const mails: PlannedDigestMail[] = groups.map((group) => {
    const byDocEntries: Array<[string, string[]]> = []
    for (const doc of group) {
      const entry = queueIdsByDocument.get(doc.workspace_id)
      if (!entry) continue
      const ids = doc.content_changes
        ? [...entry.changeQueueIds, ...entry.chatQueueIds]
        : [...entry.chatQueueIds]
      if (ids.length > 0) byDocEntries.push([doc.workspace_id, ids])
    }
    return {
      documents: group,
      queueIds: byDocEntries.flatMap(([, ids]) => ids),
      ...(byDocEntries.length > 0 ? { queueIdsByDoc: Object.fromEntries(byDocEntries) } : {})
    }
  })

  const mailed = new Set(mails.flatMap((mail) => mail.queueIds))
  return {
    mails,
    leftOver: input.queueIds.filter((id) => !mailed.has(id))
  }
}

/**
 * Falls back to the digest frequency window when a reader has no Last left,
 * widening to `carrierSince - 60s` when the carrier's save predates that window,
 * then clamps to `retentionDays` so stale stamps never mark the whole doc added.
 */
export function resolveDigestSince(
  lastVisit: Date | null,
  frequency: 'daily' | 'weekly',
  now: Date,
  retentionDays: number,
  carrierSince: Date | null = null
): Date {
  const window = frequency === 'weekly' ? 7 * DAY_MS : DAY_MS
  const windowStartMs = now.getTime() - window
  const start =
    lastVisit ??
    new Date(
      carrierSince !== null
        ? Math.min(windowStartMs, carrierSince.getTime() - CARRIER_MARGIN_MS)
        : windowStartMs
    )
  return clampChangeWindowStart(start, now, retentionDays)
}

/**
 * Walks sections in document order, absorbing live heading chats by `heading_id` (#402).
 * Removed headings keep document links and leave their chats as channel rows.
 */
export function placeSections(
  tree: SectionNode[],
  doc: DigestDocument,
  appUrl: string
): { sections: DigestChangedSection[]; channels: DigestDocument['channels'] } {
  const headingOf = (channel: DigestDocument['channels'][number]): string =>
    channel.heading_id || channel.id
  const pending = new Map(
    doc.channels.filter((channel) => channel.id).map((channel) => [headingOf(channel), channel])
  )
  const sections: DigestChangedSection[] = []

  const walk = (nodes: SectionNode[]): void => {
    for (const node of nodes) {
      // A removed section's anchor resolves to nothing, so link to the document instead.
      const live = node.status !== 'removed' && node.text.length > 0 ? node.tocId : null
      const chats = live ? (pending.get(live)?.notifications ?? []) : []
      if (live && chats.length > 0) pending.delete(live)
      if (node.status !== 'unchanged' || chats.length > 0) {
        const mag = node.magnitude
        sections.push({
          text: node.text,
          url: live ? padLink(doc.slug, { kind: 'heading', headingId: live }, appUrl) : doc.url,
          status: node.status,
          ...(node.previousText ? { previousText: node.previousText } : {}),
          ...(node.previousLevel !== undefined ? { previousLevel: node.previousLevel } : {}),
          ...(mag
            ? { magnitude: { wordsAdded: mag.wordsAdded, wordsRemoved: mag.wordsRemoved } }
            : {}),
          ...(live ? { tocId: live } : {}),
          ...(node.runs?.length ? { runs: node.runs } : {}),
          ...(chats.length > 0 ? { chats } : {})
        })
      }
      walk(node.children)
    }
  }

  walk(tree)
  return {
    sections,
    channels: doc.channels.filter((channel) => !channel.id || pending.has(headingOf(channel)))
  }
}

export function dropContentChanges(doc: DigestDocument): DigestDocument {
  const { content_changes: _dropped, reviewChangesUrl: _droppedReview, ...rest } = doc
  return { ...rest, docUnreadCount: countDocumentItems({ channels: rest.channels }) }
}

/**
 * Re-applies visibility filtering to a queued digest and partitions `email_queue` IDs
 * into kept vs dropped sets for send-time gating and `EmailSentLog` dedupe retries.
 */
export function reconcileDigestSendRows(
  payload: DigestEmailRequest,
  rows: readonly PadLinkRow[],
  now?: Date
): DigestAccessReconciliation {
  const visible = visibleDigestDocuments(rows, payload.recipient_id, now)
  const allowedDocuments = payload.documents.filter((doc) => visible.has(doc.workspace_id))
  const byDoc = payload.queue_ids_by_doc

  if (!byDoc) {
    const allIds = payload.queue_ids ? [...payload.queue_ids] : []
    const hasAllowed = allowedDocuments.length > 0
    return {
      allowedDocuments,
      keptQueueIds: hasAllowed ? allIds : [],
      droppedQueueIds: hasAllowed ? [] : allIds,
      keptQueueIdsByDoc: undefined
    }
  }

  const allowedDocIds = new Set(allowedDocuments.map((doc) => doc.workspace_id))
  const keptEntries = Object.entries(byDoc).filter(([docId]) => allowedDocIds.has(docId))
  const keptSet = new Set(keptEntries.flatMap(([, ids]) => ids))
  const allMapped = Object.values(byDoc).flat()
  const allKnown = payload.queue_ids ? [...payload.queue_ids, ...allMapped] : allMapped
  const droppedQueueIds = [...new Set(allKnown.filter((id) => !keptSet.has(id)))]

  return {
    allowedDocuments,
    keptQueueIds: [...keptSet],
    droppedQueueIds,
    keptQueueIdsByDoc: Object.fromEntries(keptEntries)
  }
}
