/**
 * Deep Change digest delivery module: owns enqueue-time digest planning,
 * Last left / baseline_at merging, serial change enrichment with transient
 * deferral, single visibility & opt-out gating (enqueue + send time),
 * adaptive grouping, email_queue ID partitioning/settlement, and Redis settings.
 *
 * Imports ZERO Redis, Prisma, Supabase, BullMQ, or env values so `rest-api`
 * (`admin.controller`, `admin.schema`) and pure unit tests load it with zero
 * worker infrastructure configured.
 */

import { createHash } from 'node:crypto'

import { countDocumentItems } from '@docs.plus/email-templates'
import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import type { Logger } from 'pino'

import type {
  ComputeDocumentChanges,
  ComputeFailureReason,
  SectionNode
} from '../../modules/document-changes/types'
import { parseCardData } from '../../modules/social-card/domain/storedData'
import type {
  DigestChangedSection,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  DigestEmailRequest,
  EmailJobData,
  NotificationType
} from '../../types/email.types'
import { clampChangeWindowStart, parseLastVisitStamp } from '../changeWindow'
import { openableSlug, padLink, type PadLinkRow } from '../padLink'
import { sanitizePlainText } from '../sanitizePlainText'
import { RAW_OR_HYPHENATED_UUID_PATTERN } from '../uuid'

export const DEFAULT_DIGEST_MAX_KB = 90
export const DIGEST_MAX_KB_MIN = 10
export const DIGEST_MAX_KB_MAX = 102

const DAY_MS = 24 * 60 * 60 * 1000

/** notification_category value written by notify_document_content_change. */
export const CONTENT_CHANGE_TYPE = 'content_change'

/** Shared skip reason when a document is private/trashed/missing for a recipient. */
export const DOC_NOT_OPENABLE_REASON = 'Document not openable by the reader'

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

/**
 * Adaptive `'auto'` sends per-document pad-clone digests for 1–2 active documents
 * and one combined `'aggregate'` email at 3+ active documents.
 */
export type DigestGrouping = 'auto' | 'document' | 'aggregate'

export interface DigestSettings {
  grouping: DigestGrouping
  maxKb: number
}

export interface DigestSettingsReader {
  mget(...keys: string[]): Promise<(string | null)[]>
}

export interface DigestSettingsStore extends DigestSettingsReader {
  set(key: string, value: string): Promise<unknown>
}

const DIGEST_GROUPING_KEY = 'email:digest-grouping'
const DIGEST_MAX_KB_KEY = 'email:digest-max-kb'

function parseDigestGrouping(raw: string | null | undefined): DigestGrouping {
  return raw === 'document' || raw === 'aggregate' || raw === 'auto' ? raw : 'auto'
}

function parseDigestMaxKb(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_DIGEST_MAX_KB
  const value = Number(raw)
  return Number.isInteger(value) && value >= DIGEST_MAX_KB_MIN && value <= DIGEST_MAX_KB_MAX
    ? value
    : DEFAULT_DIGEST_MAX_KB
}

/**
 * Reads runtime digest grouping and HTML byte cap in a single Redis `MGET`.
 * Missing Redis, read failures, or invalid values stay on `{ grouping: 'auto', maxKb: 90 }`.
 */
export async function readDigestSettings(
  redis: DigestSettingsReader | null
): Promise<DigestSettings> {
  if (!redis) return { grouping: 'auto', maxKb: DEFAULT_DIGEST_MAX_KB }
  try {
    const [rawGrouping, rawMaxKb] = await redis.mget(DIGEST_GROUPING_KEY, DIGEST_MAX_KB_KEY)
    return {
      grouping: parseDigestGrouping(rawGrouping),
      maxKb: parseDigestMaxKb(rawMaxKb)
    }
  } catch {
    return { grouping: 'auto', maxKb: DEFAULT_DIGEST_MAX_KB }
  }
}

/** Writes provided digest settings in parallel and returns the merged effective settings. */
export async function writeDigestSettings(
  redis: DigestSettingsStore,
  patch: Partial<DigestSettings>
): Promise<DigestSettings> {
  const writes: Promise<unknown>[] = []
  if (patch.grouping !== undefined) {
    writes.push(redis.set(DIGEST_GROUPING_KEY, patch.grouping))
  }
  if (patch.maxKb !== undefined) {
    writes.push(redis.set(DIGEST_MAX_KB_KEY, String(patch.maxKb)))
  }
  if (writes.length > 0) await Promise.all(writes)
  if (patch.grouping !== undefined && patch.maxKb !== undefined) {
    return { grouping: patch.grouping, maxKb: patch.maxKb }
  }
  return readDigestSettings(redis)
}

/** The human fields behind a documentId. `workspaces` holds none of them. */
export interface DigestDocumentMeta {
  title: string | null
  slug: string
  cardData?: unknown
  headBytes?: number
}

/** Transient compute refusals that should defer pgmq delivery instead of dropping changes. */
export type TransientComputeFailure = 'busy' | 'anchor-missing'

export function isTransientComputeFailure(
  reason: ComputeFailureReason
): reason is TransientComputeFailure {
  return reason === 'busy' || reason === 'anchor-missing'
}

/**
 * Raw notification data from SQL `compile_digest_emails`. It also carries `workspace_name`
 * and `workspace_slug`, left untyped on purpose: both hold the raw or lowercased id.
 */
export interface DigestRawNotification {
  /** The email_queue row id. Absent on a message from the SQL before per-mail settling. */
  queue_id?: string
  notification_type: string
  sender_name: string
  sender_id?: string | null
  sender_avatar_url: string | null
  sender_avatar_updated_at?: string | null
  message_preview: string
  channel_id: string | null
  /** Absent on a message queued before #402. */
  heading_id?: string | null
  channel_name: string
  /** `channels.workspace_id`, the exact-case documentId; null when the channel row is gone. */
  workspace_id: string | null
  created_at: string
  /** Frozen reader baseline stamped on `notifications.baseline_at` at fan-out time. */
  baseline_at?: string | null
}

export interface BuiltDigest {
  documents: DigestDocument[]
  /** Each document's own email_queue ids, by documentId. Null when a notification has none. */
  queueIdsByDocument: Map<string, string[]> | null
  /** Latest valid frozen `baseline_at` per documentId from `content_change` carriers. */
  baselineByDocument: Map<string, Date>
}

export interface DigestQueueStatusUpdate {
  status: 'sent' | 'failed' | 'skipped'
  sent_at?: string
  error_message?: string
}

/** Transport-neutral input for one Change digest delivery attempt. */
export interface DigestDeliveryInput {
  recipientId?: string | null
  recipientEmail?: string | null
  recipientName?: string | null
  recipientAvatarUrl?: string | null
  recipientAvatarUpdatedAt?: string | null
  frequency?: string
  enqueuedAt?: string
  queueIds: readonly string[]
  notifications: readonly DigestRawNotification[]
  /** When false (final pgmq attempt), drop transient refusals per doc so surviving chats/siblings deliver. */
  allowDefer: boolean
  /** Optional transport trace fields (e.g. `msgId`, `readCt`) forwarded to structured logs. */
  logContext?: Record<string, unknown>
}

/** Storage, compute, settings, enqueue, and settlement ports for Change digest preparation. */
export interface DigestDeliveryPorts {
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  readLastVisits: (recipientId: string, documentIds: string[]) => Promise<Map<string, Date | null>>
  computeChanges: ComputeDocumentChanges
  readSettings: () => Promise<DigestSettings>
  enqueueMail: (data: EmailJobData, jobId: string) => Promise<unknown>
  settleStatuses: (
    queueIds: readonly string[],
    update: DigestQueueStatusUpdate,
    options?: { throwOnError?: boolean }
  ) => Promise<void>
  appUrl: string
  supabaseUrl?: string
  retentionDays: number
  now: () => number
  logger: Logger
}

export type DigestDeliveryOutcome =
  | { status: 'queued'; grouping: DigestGrouping; mails: number; skipped: number; failed: number }
  | { status: 'skipped'; reason: 'missing-recipient' | 'empty' }
  | {
      status: 'deferred'
      reason: 'metadata-read-failed' | TransientComputeFailure | 'all-changes-failed' | 'error'
      failedChangeDocIds?: string[]
    }

export interface SendTimeRecipient {
  deleted_at: string | null
  notification_preferences: Record<string, unknown> | null
}

/** Storage port for send-time digest access and opt-out re-checks. */
export interface DigestSendGatePorts {
  readRecipient: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  now?: () => Date
}

export type DigestSendGateOutcome =
  | { action: 'send'; payload: DigestEmailRequest; skippedQueueIds?: string[] }
  | { action: 'skip'; reason: string }

export interface DigestAccessReconciliation {
  allowedDocuments: DigestDocument[]
  keptQueueIds: string[]
  droppedQueueIds: string[]
  keptQueueIdsByDoc: Record<string, string[]> | undefined
}

/** Single opt-out & erasure gate shared by send-time digest and notification checks. */
export function checkRecipientEmailEnabled(recipient: SendTimeRecipient | null): string | null {
  if (!recipient || recipient.deleted_at !== null) return 'Recipient erased or missing'
  const enabled = recipient.notification_preferences?.email_enabled
  if (enabled !== true && enabled !== 'true') return 'Email disabled by user'
  return null
}

function isRawChannelId(
  name: string,
  headingId?: string | null,
  channelId?: string | null
): boolean {
  const trimmed = name.trim()
  if (!trimmed) return true
  if (RAW_OR_HYPHENATED_UUID_PATTERN.test(trimmed)) return true
  if (headingId && trimmed === headingId) return true
  if (channelId && trimmed === channelId) return true
  return false
}

/**
 * Resolves a human heading/chat label from `DocumentMetadata.cardData.outline`
 * without decoding `Y.Doc` or emitting raw UUID `channels.name` strings.
 *
 * Order:
 * 1. Workspace chat (`headingId === documentId`) -> `"Workspace chat"`
 * 2. Legacy `cardData == null` / absent outline -> `null` (never falsely `"Removed section"`)
 * 3. Title heading (`outline.titleId === headingId`) -> `outline.title || "Title"`
 * 4. TOC heading (`outline.items`) -> `item.text`
 * 5. Truncated TOC (`outline.truncated === true`) -> `null` (heading may live past cap)
 * 6. Full TOC without match -> `"Removed section"`
 */
export function resolveHeadingLabel(
  cardData: unknown,
  documentId: string,
  headingId: string | null | undefined
): string | null {
  if (!headingId) return null
  if (headingId === documentId) return 'Workspace chat'

  const outline = parseCardData(cardData)?.outline ?? null
  if (!outline) return null

  if (outline.titleId && outline.titleId === headingId) {
    return outline.title || 'Title'
  }

  const item = outline.items.find((entry) => entry.id === headingId)
  if (item) return item.text

  if (outline.truncated === true) return null

  return 'Removed section'
}

function resolveDigestChannelName(
  meta: DigestDocumentMeta,
  documentId: string,
  n: DigestRawNotification
): string {
  const headingKey = n.heading_id ?? n.channel_id
  const fromOutline = resolveHeadingLabel(meta.cardData, documentId, headingKey)
  if (fromOutline) return fromOutline

  const raw = n.channel_name || ''
  if (!isRawChannelId(raw, n.heading_id, n.channel_id)) {
    const clean = sanitizePlainText(raw, 80)
    if (clean) return clean
  }
  return 'Section'
}

/** A heading channel's id is not the documentId (#402); a carrier's channel id is. */
export function digestDocumentId(n: DigestRawNotification): string | null {
  return n.notification_type === CONTENT_CHANGE_TYPE
    ? n.channel_id || n.workspace_id
    : n.workspace_id
}

function reviewChangesUrlFor(docUrl: string, sinceIso?: string | null): string {
  const base = docUrl.split('#')[0]?.split('?')[0] ?? docUrl
  return sinceIso
    ? `${base}#history?compare=since&since=${encodeURIComponent(sinceIso)}`
    : `${base}#history?compare=since`
}

function latestDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (a && b) return a.getTime() >= b.getTime() ? a : b
  return a ?? b ?? null
}

/** Matches `deterministicJobId('digest', ...fields)` in `queue.ts` so rolling deploys dedupe. */
function digestJobId(...fields: (string | undefined)[]): string {
  const digest = createHash('sha256').update(fields.join('|')).digest('hex').slice(0, 32)
  return `digest-${digest}`
}

/**
 * Single document-visibility rule shared across enqueue-time planning, send-time gating,
 * and `EmailSentLog` dedupe retry settlement. Missing, trashed, or ungranted Invite only
 * documents leave the digest whole so private titles never escape.
 */
function visibleDigestDocuments(
  rows: readonly PadLinkRow[],
  recipientId: string,
  now?: Date
): Map<string, DigestDocumentMeta> {
  const visible = new Map<string, DigestDocumentMeta>()
  for (const row of rows) {
    const slug = openableSlug(row, recipientId, now)
    if (slug) {
      visible.set(row.documentId, {
        title: row.title,
        slug,
        ...(row.cardData !== undefined ? { cardData: row.cardData } : {}),
        ...(row.headBytes !== undefined ? { headBytes: row.headBytes } : {})
      })
    }
  }
  return visible
}

/**
 * Leaves out every document the reader cannot open: `visible` holds only those, from
 * `visibleDigestDocuments`. Links use the pad slug, never `workspace_slug`, which is a
 * lowercased id that mints a junk draft pad. A carrier seeds the block, never a chat line.
 */
export function buildDigestDocuments(
  notifications: readonly DigestRawNotification[],
  visible: Map<string, DigestDocumentMeta>,
  appUrl: string,
  supabaseUrl?: string
): BuiltDigest {
  const documents = new Map<
    string,
    {
      meta: DigestDocumentMeta
      contentChanges?: DigestContentChanges
      baselineAt?: Date
      channels: Map<string, Omit<DigestChannel, 'url'>>
      queueIds: string[]
    }
  >()

  for (const n of notifications) {
    const documentId = digestDocumentId(n)
    const meta = documentId ? visible.get(documentId) : undefined
    if (!documentId || !meta) continue

    if (!documents.has(documentId)) {
      documents.set(documentId, { meta, channels: new Map(), queueIds: [] })
    }
    const doc = documents.get(documentId)!
    if (n.queue_id) doc.queueIds.push(n.queue_id)

    if (n.notification_type === CONTENT_CHANGE_TYPE) {
      const parsedBaseline = parseLastVisitStamp(n.baseline_at)
      if (parsedBaseline) {
        doc.baselineAt = latestDate(doc.baselineAt, parsedBaseline) ?? parsedBaseline
      }
      // Parse, not string compare: carrier timestamps can differ in fractional
      // digits or offset. An unparseable value loses on either side, so a bad
      // incoming row cannot overwrite a good earliest one.
      const since = doc.contentChanges?.since
      const incoming = Date.parse(n.created_at)
      const prior = since ? Date.parse(since) : NaN
      const keepPrior = !Number.isNaN(prior) && (Number.isNaN(incoming) || prior <= incoming)
      doc.contentChanges = {
        document_id: documentId,
        // A carrier time is not a Last left, so the email must not say "since you left".
        fromLastLeft: false,
        since: keepPrior ? since! : n.created_at
      }
      continue
    }

    const chKey = n.channel_id || 'general'

    if (!doc.channels.has(chKey)) {
      doc.channels.set(chKey, {
        name: resolveDigestChannelName(meta, documentId, n),
        id: n.channel_id || '',
        heading_id: n.heading_id || undefined,
        notifications: []
      })
    }

    doc.channels.get(chKey)!.notifications.push({
      type: normaliseNotificationType(n.notification_type),
      sender_name: n.sender_name,
      sender_avatar_url:
        resolveUserAvatarUrl(
          {
            id: n.sender_id,
            avatarUrl: n.sender_avatar_url,
            avatarUpdatedAt: n.sender_avatar_updated_at
          },
          supabaseUrl
        ) ?? undefined,
      message_preview: sanitizePlainText(n.message_preview, 200),
      action_url: '',
      created_at: n.created_at
    })
  }

  const built = Array.from(documents.entries()).map(([documentId, doc]): DigestDocument => {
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
    return {
      // A blank title is the same failure as the raw id, so it falls through to the slug.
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
    }
  })

  const baselineByDocument = new Map<string, Date>()
  for (const [documentId, doc] of documents) {
    if (doc.baselineAt) baselineByDocument.set(documentId, doc.baselineAt)
  }

  const perDocument = notifications.every((n) => n.queue_id)
  return {
    documents: built,
    queueIdsByDocument: perDocument
      ? new Map([...documents].map(([documentId, doc]) => [documentId, doc.queueIds]))
      : null,
    baselineByDocument
  }
}

function groupDigestDocuments(
  documents: DigestDocument[],
  grouping: DigestGrouping = 'auto'
): DigestDocument[][] {
  if (documents.length <= 1) return [documents]
  if (grouping === 'aggregate') return [documents]
  if (grouping === 'auto' && documents.length >= 3) return [documents]
  return documents.map((document) => [document])
}

function planDigestMails(
  documents: DigestDocument[],
  input: {
    grouping: DigestGrouping
    queueIds: readonly string[]
    queueIdsByDocument: Map<string, string[]> | null
  }
): { mails: Array<{ documents: DigestDocument[]; queueIds: string[] }>; leftOver: string[] } {
  const groups = groupDigestDocuments(documents, input.grouping)
  if (!input.queueIdsByDocument) {
    const shared = [...input.queueIds]
    return {
      mails: groups.map((group) => ({ documents: group, queueIds: shared })),
      leftOver: []
    }
  }

  const perMail = groups.map((group) =>
    group.flatMap((doc) => input.queueIdsByDocument!.get(doc.workspace_id) ?? [])
  )
  const mailed = new Set(perMail.flat())
  return {
    mails: groups.map((group, index) => ({ documents: group, queueIds: perMail[index]! })),
    leftOver: input.queueIds.filter((id) => !mailed.has(id))
  }
}

function normaliseDigestFrequency(raw: string | undefined): 'daily' | 'weekly' {
  return raw === 'weekly' ? 'weekly' : 'daily'
}

/**
 * A reader with no last visit is common, not exceptional: the owner branch of
 * `notify_document_content_change` reaches owners who never joined. The floor
 * bounds a stale reader, because a `since` older than every surviving row makes
 * the whole document read as added.
 */
function resolveDigestSince(
  lastVisit: Date | null,
  frequency: 'daily' | 'weekly',
  now: Date,
  retentionDays: number
): Date {
  const window = frequency === 'weekly' ? 7 * DAY_MS : DAY_MS
  const start = lastVisit ?? new Date(now.getTime() - window)
  return clampChangeWindowStart(start, now, retentionDays)
}

/**
 * One walk, so every Section keeps its document place. A heading chat moves
 * only under a live heading; a removed heading's chat keeps its channel row.
 * Chats match by heading_id, because a new channel's id is not its toc-id (#402).
 * A nameless changed row is kept, because a changed heading is never dropped.
 */
function placeSections(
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
      // A removed section's anchor resolves to nothing, so this links to
      // the document rather than offering a link that goes nowhere.
      const live = node.status !== 'removed' && node.text.length > 0 ? node.tocId : null
      const chats = live ? (pending.get(live)?.notifications ?? []) : []
      if (live && chats.length > 0) pending.delete(live)
      const changed = node.status !== 'unchanged'
      if (changed || chats.length > 0) {
        sections.push({
          text: node.text,
          url: live ? padLink(doc.slug, { kind: 'heading', headingId: live }, appUrl) : doc.url,
          status: node.status,
          ...(node.previousText ? { previousText: node.previousText } : {}),
          ...(node.previousLevel !== undefined ? { previousLevel: node.previousLevel } : {}),
          ...(node.magnitude
            ? {
                magnitude: {
                  wordsAdded: node.magnitude.wordsAdded,
                  wordsRemoved: node.magnitude.wordsRemoved
                }
              }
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

function dropContentChanges(doc: DigestDocument): DigestDocument {
  const { content_changes: _dropped, reviewChangesUrl: _droppedReview, ...rest } = doc
  return { ...rest, docUnreadCount: countDocumentItems({ channels: rest.channels }) }
}

interface EnrichContext {
  computeChanges: ComputeDocumentChanges
  readLastVisits: DigestDeliveryPorts['readLastVisits']
  logger: Logger
  recipientId: string
  frequency: 'daily' | 'weekly'
  now: Date
  retentionDays: number
  appUrl: string
  baselineByDocument: ReadonlyMap<string, Date>
  allowDefer: boolean
}

async function withSections(
  doc: DigestDocument,
  ctx: EnrichContext,
  lastVisit: Date | null
): Promise<
  { kind: 'ok'; doc: DigestDocument } | { kind: 'defer'; reason: TransientComputeFailure }
> {
  const documentId = doc.workspace_id
  const effectiveVisit = latestDate(ctx.baselineByDocument.get(documentId) ?? null, lastVisit)
  const since = resolveDigestSince(effectiveVisit, ctx.frequency, ctx.now, ctx.retentionDays)
  const outcome = await ctx.computeChanges({
    documentId,
    since,
    until: ctx.now,
    scope: 'headings'
  })

  if (!outcome.ok) {
    ctx.logger.warn({ documentId, reason: outcome.reason }, 'Digest change compute refused')
    if (isTransientComputeFailure(outcome.reason)) {
      return { kind: 'defer', reason: outcome.reason }
    }
    return { kind: 'ok', doc: dropContentChanges(doc) }
  }

  // `changed` is the summary's own answer. Dropping the block here is what stops
  // a card whose body reads "0 sections changed".
  if (!outcome.result.changed) {
    return { kind: 'ok', doc: dropContentChanges(doc) }
  }

  const placed = placeSections(outcome.result.sections ?? [], doc, ctx.appUrl)
  if (placed.sections.length === 0) return { kind: 'ok', doc: dropContentChanges(doc) }

  // A floor, never a census: a service-role write carries no person, and a failed
  // profile lookup resolves to none. So 0 is a real answer and stays absent, and
  // the renderer never says "0 people".
  const contributorCount = outcome.result.summary.contributors.length
  const sinceIso = since.toISOString()
  const content_changes: DigestContentChanges = {
    document_id: documentId,
    // Overwritten on the success path only, so the "changed since" line and the
    // rows beneath it describe one window.
    since: sinceIso,
    // Explicit false, never an omitted key: absent means enrichment never ran,
    // and the renderer must not read that as the frequency fallback.
    // The retention floor can clamp the start past Last left. The words "since you
    // left" would then name a date months after the real one, so the clamp wins.
    fromLastLeft: effectiveVisit !== null && since.getTime() === effectiveVisit.getTime(),
    sections: placed.sections,
    ...(contributorCount > 0 ? { contributorCount } : {})
  }
  return {
    kind: 'ok',
    doc: {
      ...doc,
      channels: placed.channels,
      content_changes,
      reviewChangesUrl: reviewChangesUrlFor(doc.url, sinceIso),
      docUnreadCount: countDocumentItems({ channels: placed.channels, content_changes })
    }
  }
}

async function enrichDigestDocuments(
  documents: DigestDocument[],
  ctx: EnrichContext
): Promise<{
  documents: DigestDocument[]
  deferReason: TransientComputeFailure | null
  failedChangeDocIds: string[]
}> {
  let visits: Map<string, Date | null>
  if (documents.some((doc) => doc.content_changes)) {
    try {
      visits = await ctx.readLastVisits(
        ctx.recipientId,
        documents.map((doc) => doc.workspace_id)
      )
    } catch (err) {
      ctx.logger.warn(
        { err, recipientId: ctx.recipientId },
        'Digest last-visit read threw; falling back to carrier baselines'
      )
      visits = new Map()
    }
  } else {
    visits = new Map()
  }

  const enriched: DigestDocument[] = []
  const failedChangeDocIds: string[] = []

  // Serial on purpose: a loaded room costs 16.5-17x its stored snapshot in heap,
  // and the profile read inside compute makes the loop I/O-bound anyway.
  for (const doc of documents) {
    const documentId = doc.workspace_id
    if (!doc.content_changes) {
      enriched.push(doc)
      continue
    }
    try {
      const result = await withSections(doc, ctx, visits.get(documentId) ?? null)
      if (result.kind === 'defer') {
        if (ctx.allowDefer) {
          return { documents: [], deferReason: result.reason, failedChangeDocIds: [documentId] }
        }
        failedChangeDocIds.push(documentId)
        enriched.push(dropContentChanges(doc))
        continue
      }
      enriched.push(result.doc)
    } catch (err) {
      ctx.logger.warn({ err, documentId }, 'Digest change enrichment failed')
      failedChangeDocIds.push(documentId)
      enriched.push(dropContentChanges(doc))
    }
  }

  return { documents: enriched, deferReason: null, failedChangeDocIds }
}

/**
 * End-to-end enqueue-time Change digest delivery: validates recipient, reads & filters
 * document visibility, builds documents, merges Last left + frozen `baseline_at`,
 * enriches section changes serially, reads digest settings lazily only on send,
 * groups and enqueues deterministic jobs, and settles leftover `email_queue` rows.
 */
export async function deliverDigest(
  input: DigestDeliveryInput,
  ports: DigestDeliveryPorts
): Promise<DigestDeliveryOutcome> {
  const { recipientEmail, recipientId, queueIds, notifications } = input
  if (!recipientEmail || !recipientId) {
    await ports.settleStatuses(queueIds, {
      status: 'skipped',
      error_message: 'Missing recipient email or id'
    })
    return { status: 'skipped', reason: 'missing-recipient' }
  }

  const parsedAnchor = input.enqueuedAt ? Date.parse(input.enqueuedAt) : Number.NaN
  const anchorDate = Number.isNaN(parsedAnchor) ? new Date(ports.now()) : new Date(parsedAnchor)
  const anchorIso = anchorDate.toISOString()
  const frequency = normaliseDigestFrequency(input.frequency)

  try {
    // One visibility filter for the whole digest so private/trashed docs leave whole.
    // Metadata failures defer ahead of any empty check so carrier rows are never acked empty.
    const docIds = [...new Set(notifications.flatMap((n) => digestDocumentId(n) ?? []))]
    let metaById: Map<string, DigestDocumentMeta>
    try {
      const rows = docIds.length > 0 ? await ports.readPadRows(docIds) : []
      metaById = visibleDigestDocuments(rows, recipientId)
    } catch (err) {
      ports.logger.error({ ...input.logContext, err }, 'Digest metadata read failed')
      return { status: 'deferred', reason: 'metadata-read-failed' }
    }

    const recipientAvatarUrl =
      resolveUserAvatarUrl(
        {
          id: recipientId,
          avatarUrl: input.recipientAvatarUrl,
          avatarUpdatedAt: input.recipientAvatarUpdatedAt
        },
        ports.supabaseUrl
      ) ?? undefined

    // Pure and built before compute so enrichment failure fallbacks still carry pad links.
    const {
      documents: built,
      queueIdsByDocument,
      baselineByDocument
    } = buildDigestDocuments(notifications, metaById, ports.appUrl, ports.supabaseUrl)

    const {
      documents: enriched,
      deferReason,
      failedChangeDocIds
    } = await enrichDigestDocuments(built, {
      computeChanges: ports.computeChanges,
      readLastVisits: ports.readLastVisits,
      logger: ports.logger,
      appUrl: ports.appUrl,
      recipientId,
      frequency,
      now: anchorDate,
      retentionDays: ports.retentionDays,
      baselineByDocument,
      allowDefer: input.allowDefer
    })

    if (deferReason !== null) {
      return { status: 'deferred', reason: deferReason }
    }

    const surviving = enriched.filter(
      (doc) => doc.content_changes || doc.channels.some((ch) => ch.notifications.length > 0)
    )
    if (surviving.length === 0) {
      if (failedChangeDocIds.length > 0) {
        return { status: 'deferred', reason: 'all-changes-failed', failedChangeDocIds }
      }
      await ports.settleStatuses(queueIds, {
        status: 'skipped',
        error_message: 'No digest content'
      })
      return { status: 'skipped', reason: 'empty' }
    }

    // Lazy settings read: defer and skip arms above never touch Redis.
    const { grouping, maxKb } = await ports.readSettings()
    const plan = planDigestMails(surviving, { grouping, queueIds, queueIdsByDocument })
    const maxBytes = maxKb * 1024
    const queueKey = [...queueIds].sort().join(',')

    for (const { documents, queueIds: mailQueueIds } of plan.mails) {
      const resolvedAggregate = documents.length > 1
      const docKey = documents.map((document) => document.workspace_id).join(',')
      const queueIdsByDoc = queueIdsByDocument
        ? Object.fromEntries(
            documents
              .map(
                (doc) => [doc.workspace_id, queueIdsByDocument.get(doc.workspace_id) ?? []] as const
              )
              .filter(([, ids]) => ids.length > 0)
          )
        : undefined
      const digestPayload: DigestEmailRequest = {
        to: recipientEmail,
        recipient_name: input.recipientName || 'User',
        recipient_id: recipientId,
        ...(recipientAvatarUrl ? { recipient_avatar_url: recipientAvatarUrl } : {}),
        frequency,
        documents,
        period_end: anchorIso,
        queue_ids: mailQueueIds,
        max_bytes: maxBytes,
        ...(queueIdsByDoc && Object.keys(queueIdsByDoc).length > 0
          ? { queue_ids_by_doc: queueIdsByDoc }
          : {})
      }
      // Key digest jobId on the resolved mode so `'auto'` matches `'document'`/`'aggregate'` consistently.
      const idempotencyJobId = resolvedAggregate
        ? digestJobId(recipientId, input.frequency, queueKey)
        : digestJobId(recipientId, input.frequency, docKey, queueKey)
      await ports.enqueueMail(
        { type: 'digest', payload: digestPayload, created_at: anchorIso },
        idempotencyJobId
      )
    }

    // A mailed row stays 'processing' until the email worker hears from the provider.
    // Settled after the loop so a failed enqueue leaves leftover rows in 'processing' for retry.
    const failedQueueIdSet =
      failedChangeDocIds.length > 0 && queueIdsByDocument
        ? new Set(failedChangeDocIds.flatMap((docId) => queueIdsByDocument.get(docId) ?? []))
        : null
    const failedLeftOver = failedQueueIdSet
      ? plan.leftOver.filter((id) => failedQueueIdSet.has(id))
      : []
    const skippedLeftOver = failedQueueIdSet
      ? plan.leftOver.filter((id) => !failedQueueIdSet.has(id))
      : plan.leftOver

    if (failedLeftOver.length > 0) {
      await ports.settleStatuses(failedLeftOver, {
        status: 'failed',
        error_message: 'Digest change compute failed on final attempt'
      })
    }
    if (skippedLeftOver.length > 0) {
      await ports.settleStatuses(skippedLeftOver, {
        status: 'skipped',
        error_message: 'Not in any digest mail'
      })
    }

    return {
      status: 'queued',
      grouping,
      mails: plan.mails.length,
      skipped: skippedLeftOver.length,
      failed: failedLeftOver.length
    }
  } catch (err) {
    ports.logger.error({ ...input.logContext, err }, 'Error processing digest queue message')
    return { status: 'deferred', reason: 'error' }
  }
}

/**
 * Re-applies the single visibility rule to a queued digest payload and partitions its
 * `email_queue` rows into kept vs dropped sets. Shared by send-time gating and
 * `EmailSentLog` dedupe retry settling so partial stripping never stamps blocked rows 'sent'.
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
    return allowedDocuments.length > 0
      ? {
          allowedDocuments,
          keptQueueIds: allIds,
          droppedQueueIds: [],
          keptQueueIdsByDoc: undefined
        }
      : {
          allowedDocuments: [],
          keptQueueIds: [],
          droppedQueueIds: allIds,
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

/**
 * Send-time Change digest gate: checks recipient opt-out and live pad visibility concurrently,
 * strips newly restricted documents, and partitions dropped `email_queue` rows as skipped.
 * Lookup errors throw so BullMQ retries on transient database outages.
 */
export async function gateDigestAtSendTime(
  payload: DigestEmailRequest,
  ports: DigestSendGatePorts
): Promise<DigestSendGateOutcome> {
  const recipientId = payload.recipient_id
  const docIds = [...new Set(payload.documents.map((doc) => doc.workspace_id).filter(Boolean))]

  const [recipient, rows] = await Promise.all([
    recipientId ? ports.readRecipient(recipientId) : Promise.resolve(undefined),
    docIds.length > 0 ? ports.readPadRows(docIds) : Promise.resolve<PadLinkRow[]>([])
  ])

  if (recipient !== undefined) {
    const skipReason = checkRecipientEmailEnabled(recipient)
    if (skipReason) return { action: 'skip', reason: skipReason }
  }

  if (docIds.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }

  const reconciled = reconcileDigestSendRows(payload, rows, ports.now?.())
  if (reconciled.allowedDocuments.length === 0) {
    return { action: 'skip', reason: 'No openable documents remaining' }
  }
  if (reconciled.allowedDocuments.length < payload.documents.length) {
    if (reconciled.keptQueueIdsByDoc) {
      return {
        action: 'send',
        payload: {
          ...payload,
          documents: reconciled.allowedDocuments,
          queue_ids: reconciled.keptQueueIds,
          queue_ids_by_doc: reconciled.keptQueueIdsByDoc
        },
        ...(reconciled.droppedQueueIds.length > 0
          ? { skippedQueueIds: reconciled.droppedQueueIds }
          : {})
      }
    }
    return {
      action: 'send',
      payload: { ...payload, documents: reconciled.allowedDocuments }
    }
  }
  return { action: 'send', payload }
}
