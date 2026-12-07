/**
 * Pure digest shaping, grouping, heading-label resolution, privacy gating, and
 * change enrichment. Imports ZERO Redis, Prisma, Supabase, or env values so
 * unit tests and schema modules can load it with no infrastructure configured.
 */

import type { Logger } from 'pino'

import type { ComputeDocumentChanges, SectionNode } from '../../modules/document-changes/types'
import { parseCardData } from '../../modules/social-card/domain/storedData'
import type {
  DigestChangedSection,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  NotificationType
} from '../../types/email.types'
import { openableSlug, padLink, type PadLinkRow } from '../padLink'
import { sanitizePlainText } from '../sanitizePlainText'
import { trustedAvatarUrl } from '../trustedAvatarUrl'
import { RAW_OR_HYPHENATED_UUID_PATTERN } from '../uuid'

export const DEFAULT_DIGEST_MAX_KB = 90
export const DIGEST_MAX_KB_MIN = 10
export const DIGEST_MAX_KB_MAX = 102

const DAY_MS = 24 * 60 * 60 * 1000

/** notification_category value written by notify_document_content_change. */
export const CONTENT_CHANGE_TYPE = 'content_change'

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

/**
 * Raw notification data from SQL compile_digest_emails. It also carries `workspace_name`
 * and `workspace_slug`, left untyped on purpose: both hold the raw or lowercased id.
 */
export interface DigestRawNotification {
  /** The email_queue row id. Absent on a message from the SQL before per-mail settling. */
  queue_id?: string
  notification_type: string
  sender_name: string
  sender_avatar_url: string | null
  message_preview: string
  channel_id: string | null
  /** Absent on a message queued before #402. */
  heading_id?: string | null
  channel_name: string
  /** `channels.workspace_id`, the exact-case documentId; null when the channel row is gone. */
  workspace_id: string | null
  created_at: string
}

export interface BuiltDigest {
  documents: DigestDocument[]
  /** Each document's own email_queue ids, by documentId. Null when a notification has none. */
  queueIdsByDocument: Map<string, string[]> | null
}

/** Last left for every document in one digest. A missing id means no visit. */
export type ReadDigestLastVisits = (
  recipientId: string,
  documentIds: string[]
) => Promise<Map<string, Date | null>>

/**
 * Collaborators arrive as arguments, so this module imports no Prisma client,
 * no Supabase client and no queue, and a unit test can pass a throwing compute.
 */
export interface EnrichDigestOptions {
  computeChanges: ComputeDocumentChanges
  readLastVisits: ReadDigestLastVisits
  logger: Logger
  recipientId: string
  frequency: 'daily' | 'weekly'
  now: Date
  retentionDays: number
  appUrl: string
}

/** `defer` leaves the rows `processing` so pgmq redelivers; `skip` acks them. */
export type DigestOutcome =
  { kind: 'defer' } | { kind: 'skip' } | { kind: 'send'; documents: DigestDocument[] }

/** One mail: its documents and the email_queue rows it settles. */
export interface DigestMail {
  documents: DigestDocument[]
  queueIds: string[]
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

function countDocUnread(doc: Pick<DigestDocument, 'channels' | 'content_changes'>): number {
  return (
    doc.channels.reduce((sum, ch) => sum + ch.notifications.length, 0) +
    (doc.content_changes?.sections ?? []).reduce((sum, s) => sum + (s.chats?.length ?? 0), 0) +
    (doc.content_changes ? 1 : 0)
  )
}

function reviewChangesUrlFor(docUrl: string): string {
  const base = docUrl.split('#')[0]?.split('?')[0] ?? docUrl
  return `${base}#history?compare=since`
}

/**
 * Leaves out every document the reader cannot open: `visible` holds only those, from
 * `visibleDigestDocuments`. Links use the pad slug, never `workspace_slug`, which is a
 * lowercased id that mints a junk draft pad. A carrier seeds the block, never a chat line.
 */
export function buildDigestDocuments(
  notifications: DigestRawNotification[],
  visible: Map<string, DigestDocumentMeta>,
  appUrl: string,
  supabaseUrl?: string
): BuiltDigest {
  const documents = new Map<
    string,
    {
      meta: DigestDocumentMeta
      contentChanges?: DigestContentChanges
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
      sender_avatar_url: trustedAvatarUrl(n.sender_avatar_url, supabaseUrl) ?? undefined,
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
      docUnreadCount: countDocUnread({ channels, content_changes }),
      ...(content_changes ? { content_changes, reviewChangesUrl: reviewChangesUrlFor(url) } : {})
    }
  })

  const perDocument = notifications.every((n) => n.queue_id)
  return {
    documents: built,
    queueIdsByDocument: perDocument
      ? new Map([...documents].map(([documentId, doc]) => [documentId, doc.queueIds]))
      : null
  }
}

/**
 * Splits active documents into digest mails:
 * - `'auto'` (default): 1–2 documents -> one pad-clone mail per doc; 3+ -> one combined aggregate mail.
 * - `'document'`: always one mail per document.
 * - `'aggregate'`: always one combined mail.
 */
export function groupDigestDocuments(
  documents: DigestDocument[],
  grouping: DigestGrouping = 'auto'
): DigestDocument[][] {
  if (documents.length <= 1) return [documents]
  if (grouping === 'aggregate') return [documents]
  if (grouping === 'auto' && documents.length >= 3) return [documents]
  return documents.map((document) => [document])
}

/**
 * The email_queue ids each mail settles, and the ids no mail carries. A row of a
 * document that was left out, emptied, or has no live channel lands in `leftOver`.
 * A message without per-notification ids keeps every id on every mail.
 */
export function splitDigestQueueIds(
  groups: DigestDocument[][],
  allQueueIds: string[],
  queueIdsByDocument: Map<string, string[]> | null
): { perMail: string[][]; leftOver: string[] } {
  if (!queueIdsByDocument) return { perMail: groups.map(() => allQueueIds), leftOver: [] }

  const perMail = groups.map((documents) =>
    documents.flatMap((doc) => queueIdsByDocument.get(doc.workspace_id) ?? [])
  )
  const mailed = new Set(perMail.flat())
  return { perMail, leftOver: allQueueIds.filter((id) => !mailed.has(id)) }
}

/** The payload frequency is the user's preference, not the queue type. */
export function normaliseDigestFrequency(raw: string | undefined): 'daily' | 'weekly' {
  return raw === 'weekly' ? 'weekly' : 'daily'
}

/**
 * The name, the links and the block all read this map, so a document the reader
 * cannot open leaves the digest whole. Without it a reader holding an old chat line
 * would learn the title of a document that has since turned private.
 */
export function visibleDigestDocuments(
  rows: PadLinkRow[],
  recipientId: string
): Map<string, DigestDocumentMeta> {
  const visible = new Map<string, DigestDocumentMeta>()
  for (const row of rows) {
    const slug = openableSlug(row, recipientId)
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
 * A missing or unparseable stamp is no Last left, and the caller then falls back
 * to the frequency window. That widens the window rather than costing the reader
 * the block, which is the safe direction for a fact this cannot read.
 */
export function parseLastVisitStamp(raw: string | null | undefined): Date | null {
  if (!raw) return null
  const at = new Date(raw)
  return Number.isNaN(at.getTime()) ? null : at
}

/** Needs no setting, so the defer and skip arms answer before any Redis read. */
export function decideDigestOutcome(input: {
  /** Built from `visibleDigestDocuments`, then enriched; empty when the read failed. */
  documents: DigestDocument[]
  /** The metadata read threw, so no document has a slug or an audience answer. */
  metaReadFailed: boolean
}): DigestOutcome {
  // Ahead of the empty arm, and that order is the rule. A failed read leaves every
  // document out, so the digest lands here reading empty. Acking it marks the
  // carriers read, and the 24-hour dedupe then eats the next fan-out.
  if (input.metaReadFailed) return { kind: 'defer' }

  const documents = input.documents.filter(
    (doc) => doc.content_changes || doc.channels.some((ch) => ch.notifications.length > 0)
  )

  // A genuinely empty digest is an answer. The caller marks it and acks, or pgmq
  // redelivers the same empty digest forever.
  if (documents.length === 0) return { kind: 'skip' }

  return { kind: 'send', documents }
}

/** The mails a `send` outcome makes. `leftOver` rows are in no mail and settle `skipped`. */
export function planDigestMails(
  documents: DigestDocument[],
  input: {
    grouping: DigestGrouping
    /** The message's whole queue id list. */
    queueIds: string[]
    /** From `buildDigestDocuments`; null when a notification has no queue id. */
    queueIdsByDocument: Map<string, string[]> | null
  }
): { mails: DigestMail[]; leftOver: string[] } {
  const groups = groupDigestDocuments(documents, input.grouping)
  const { perMail, leftOver } = splitDigestQueueIds(
    groups,
    input.queueIds,
    input.queueIdsByDocument
  )
  return {
    mails: groups.map((group, index) => ({ documents: group, queueIds: perMail[index]! })),
    leftOver
  }
}

/**
 * Clamps a change-window start to the retention floor (when pruning is enabled)
 * and never past `now`. Shared by the change digest and MCP `get_changes` (#345).
 */
export function clampChangeWindowStart(start: Date, now: Date, retentionDays: number): Date {
  // 0 disables pruning entirely (env.schema.ts), so there is no floor to clamp to.
  const floor =
    retentionDays > 0 ? now.getTime() - retentionDays * DAY_MS : Number.NEGATIVE_INFINITY
  // A clock-skewed future visit would give compute a baseline newer than its own
  // head, so the window never starts after it ends.
  return new Date(Math.min(Math.max(start.getTime(), floor), now.getTime()))
}

/**
 * A reader with no last visit is common, not exceptional: the owner branch of
 * `notify_document_content_change` reaches owners who never joined. The floor
 * bounds a stale reader, because a `since` older than every surviving row makes
 * the whole document read as added.
 */
export function resolveDigestSince(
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
          ...(node.previousLevel !== undefined ? { previousLevel: node.previousLevel } : {}),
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
  return { ...rest, docUnreadCount: countDocUnread({ channels: rest.channels }) }
}

async function withSections(
  doc: DigestDocument,
  options: EnrichDigestOptions,
  lastVisit: Date | null
): Promise<DigestDocument> {
  const documentId = doc.workspace_id
  const since = resolveDigestSince(lastVisit, options.frequency, options.now, options.retentionDays)
  const outcome = await options.computeChanges({
    documentId,
    since,
    until: options.now,
    scope: 'headings'
  })

  if (!outcome.ok) {
    options.logger.warn({ documentId, reason: outcome.reason }, 'Digest change compute refused')
    return dropContentChanges(doc)
  }

  // `changed` is the summary's own answer. Dropping the block here is what stops
  // a card whose body reads "0 sections changed".
  if (!outcome.result.changed) {
    return dropContentChanges(doc)
  }

  const placed = placeSections(outcome.result.sections ?? [], doc, options.appUrl)
  if (placed.sections.length === 0) return dropContentChanges(doc)

  // A floor, never a census: a service-role write carries no person, and a failed
  // profile lookup resolves to none. So 0 is a real answer and stays absent, and
  // the renderer never says "0 people".
  const contributorCount = outcome.result.summary.contributors.length
  const content_changes: DigestContentChanges = {
    document_id: documentId,
    // Overwritten on the success path only, so the "changed since" line and the
    // rows beneath it describe one window.
    since: since.toISOString(),
    // Explicit false, never an omitted key: absent means enrichment never ran,
    // and the renderer must not read that as the frequency fallback.
    // The retention floor can clamp the start past Last left. The words "since you
    // left" would then name a date months after the real one, so the clamp wins.
    fromLastLeft: lastVisit !== null && since.getTime() === lastVisit.getTime(),
    sections: placed.sections,
    ...(contributorCount > 0 ? { contributorCount } : {})
  }
  return {
    ...doc,
    channels: placed.channels,
    content_changes,
    reviewChangesUrl: reviewChangesUrlFor(doc.url),
    docUnreadCount: countDocUnread({ channels: placed.channels, content_changes })
  }
}

/**
 * Compute runs only where a carrier seeded a block, on a document the reader may
 * open, so it cannot defeat `content_email_muted_at`.
 */
export async function enrichDigestDocuments(
  documents: DigestDocument[],
  options: EnrichDigestOptions
): Promise<DigestDocument[]> {
  const visits = await options.readLastVisits(
    options.recipientId,
    documents.map((doc) => doc.workspace_id)
  )
  const enriched: DigestDocument[] = []

  // Serial on purpose: a loaded room costs 16.5-17x its stored snapshot in heap,
  // and the profile read inside compute makes the loop I/O-bound anyway.
  for (const doc of documents) {
    const documentId = doc.workspace_id
    // Per-document, so one bad snapshot costs its own block and not the digest.
    // A section list is decoration, not the answer to a privacy question, so a
    // failure logs and omits the detail; it never defers the message.
    try {
      enriched.push(
        doc.content_changes ? await withSections(doc, options, visits.get(documentId) ?? null) : doc
      )
    } catch (err) {
      options.logger.warn({ err, documentId }, 'Digest change enrichment failed')
      enriched.push(doc.content_changes ? dropContentChanges(doc) : doc)
    }
  }

  return enriched
}
