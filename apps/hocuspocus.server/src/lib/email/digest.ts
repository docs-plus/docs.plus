/**
 * Zero-infra Change digest orchestration and Redis runtime settings.
 * Pure projection, grouping, and visibility rules live in `./digestModel.ts`.
 */

import { countDocumentItems } from '@docs.plus/email-templates'
import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import type { Logger } from 'pino'

import type { ComputeDocumentChanges } from '../../modules/document-changes'
import type {
  DigestContentChanges,
  DigestDocument,
  DigestEmailRequest,
  EmailJobData
} from '../../types/email.types'
import type { PadLinkRow } from '../padLink'
import {
  buildDigestDocuments,
  checkRecipientEmailEnabled,
  digestDocumentId,
  type DigestDocumentMeta,
  type DigestGrouping,
  type DigestRawNotification,
  dropContentChanges,
  isTransientComputeFailure,
  latestDate,
  normaliseDigestFrequency,
  placeSections,
  planDigestMails,
  reconcileDigestSendRows,
  resolveAnchorDate,
  resolveDigestSince,
  reviewChangesUrlFor,
  type SendTimeRecipient,
  type TransientComputeFailure,
  visibleDigestDocuments
} from './digestModel'

export const DEFAULT_DIGEST_MAX_KB = 90
export const DIGEST_MAX_KB_MIN = 10
export const DIGEST_MAX_KB_MAX = 102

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
 * Reads digest grouping and HTML byte cap in one Redis `MGET`.
 * Missing Redis, read failures, or invalid values fall back to defaults.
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
  if (patch.grouping !== undefined) writes.push(redis.set(DIGEST_GROUPING_KEY, patch.grouping))
  if (patch.maxKb !== undefined) writes.push(redis.set(DIGEST_MAX_KB_KEY, String(patch.maxKb)))
  if (writes.length > 0) await Promise.all(writes)
  if (patch.grouping !== undefined && patch.maxKb !== undefined) {
    return { grouping: patch.grouping, maxKb: patch.maxKb }
  }
  return readDigestSettings(redis)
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
  /** When false (final pgmq attempt), drop transient refusals per doc so surviving content delivers. */
  allowDefer: boolean
  /** Optional transport trace fields (e.g. `msgId`, `readCt`) forwarded to structured logs. */
  logContext?: Record<string, unknown>
}

/** Storage, compute, settings, job-id, enqueue, and settlement ports for digest delivery. */
export interface DigestDeliveryPorts {
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  readLastVisits: (recipientId: string, documentIds: string[]) => Promise<Map<string, Date | null>>
  computeChanges: ComputeDocumentChanges
  readSettings: () => Promise<DigestSettings>
  buildJobId: (...fields: (string | undefined)[]) => string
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

/** Storage port for send-time digest access and opt-out re-checks. */
export interface DigestSendGatePorts {
  readRecipient: (userId: string) => Promise<SendTimeRecipient | null>
  readPadRows: (documentIds: string[]) => Promise<PadLinkRow[]>
  now?: () => Date
}

export type DigestSendGateOutcome =
  | { action: 'send'; payload: DigestEmailRequest; skippedQueueIds?: string[] }
  | { action: 'skip'; reason: string }

interface EnrichContext {
  ports: Pick<
    DigestDeliveryPorts,
    'computeChanges' | 'readLastVisits' | 'logger' | 'appUrl' | 'retentionDays'
  >
  recipientId: string
  frequency: 'daily' | 'weekly'
  now: Date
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
  const { ports } = ctx
  const documentId = doc.workspace_id
  const effectiveVisit = latestDate(ctx.baselineByDocument.get(documentId) ?? null, lastVisit)
  const parsedCarrierSince = doc.content_changes?.since
    ? Date.parse(doc.content_changes.since)
    : Number.NaN
  const carrierSince = Number.isNaN(parsedCarrierSince) ? null : new Date(parsedCarrierSince)
  const since = resolveDigestSince(
    effectiveVisit,
    ctx.frequency,
    ctx.now,
    ports.retentionDays,
    carrierSince
  )
  const outcome = await ports.computeChanges({
    documentId,
    since,
    until: ctx.now,
    scope: 'headings'
  })

  if (!outcome.ok) {
    ports.logger.warn({ documentId, reason: outcome.reason }, 'Digest change compute refused')
    if (isTransientComputeFailure(outcome.reason)) return { kind: 'defer', reason: outcome.reason }
    return { kind: 'ok', doc: dropContentChanges(doc) }
  }

  // Drop empty windows so the email never renders a card saying "0 sections changed".
  if (!outcome.result.changed) return { kind: 'ok', doc: dropContentChanges(doc) }

  const placed = placeSections(outcome.result.sections ?? [], doc, ports.appUrl)
  if (placed.sections.length === 0) return { kind: 'ok', doc: dropContentChanges(doc) }

  // Omit 0 contributors: service-role writes carry no person and must not render "0 people".
  // Exclude the recipient so their own trailing save never inflates "N people contributed".
  const contributorCount = outcome.result.summary.contributors.filter(
    (person) => person.id !== ctx.recipientId
  ).length
  const sinceIso = since.toISOString()
  const content_changes: DigestContentChanges = {
    document_id: documentId,
    since: sinceIso,
    // Explicit boolean; false when retention clamp moved start past Last left.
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
  const changeDocIds = documents.filter((doc) => doc.content_changes).map((doc) => doc.workspace_id)
  let visits = new Map<string, Date | null>()
  if (changeDocIds.length > 0) {
    try {
      visits = await ctx.ports.readLastVisits(ctx.recipientId, changeDocIds)
    } catch (err) {
      ctx.ports.logger.warn(
        { err, recipientId: ctx.recipientId },
        'Digest last-visit read threw; falling back to carrier baselines'
      )
    }
  }

  const enriched: DigestDocument[] = []
  const failedChangeDocIds: string[] = []

  // Serial on purpose: a loaded room costs 16.5-17x its stored snapshot in heap.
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
      ctx.ports.logger.warn({ err, documentId }, 'Digest change enrichment failed')
      failedChangeDocIds.push(documentId)
      enriched.push(dropContentChanges(doc))
    }
  }

  return { documents: enriched, deferReason: null, failedChangeDocIds }
}

/**
 * Orchestrates enqueue-time Change digest delivery: visibility gating, serial enrichment,
 * lazy settings read, deterministic mail enqueue, and leftover `email_queue` settlement.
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

  const anchorDate = resolveAnchorDate(input.enqueuedAt, ports.now)
  const anchorIso = anchorDate.toISOString()
  const frequency = normaliseDigestFrequency(input.frequency)

  try {
    // Metadata failures defer ahead of the empty check so carrier rows are never acked empty.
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

    // Build before compute so enrichment failure fallbacks still carry pad links.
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
      ports,
      recipientId,
      frequency,
      now: anchorDate,
      baselineByDocument,
      allowDefer: input.allowDefer
    })

    if (deferReason !== null) return { status: 'deferred', reason: deferReason }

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

    for (const { documents, queueIds: mailQueueIds, queueIdsByDoc } of plan.mails) {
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
        ...(queueIdsByDoc ? { queue_ids_by_doc: queueIdsByDoc } : {})
      }
      // Key jobId on resolved mode so `'auto'` matches `'document'`/`'aggregate'` consistently.
      const idempotencyJobId =
        documents.length > 1
          ? ports.buildJobId(recipientId, input.frequency, queueKey)
          : ports.buildJobId(
              recipientId,
              input.frequency,
              documents.map((document) => document.workspace_id).join(','),
              queueKey
            )
      await ports.enqueueMail(
        { type: 'digest', payload: digestPayload, created_at: anchorIso },
        idempotencyJobId
      )
    }

    // Settle after the enqueue loop so a failed enqueue leaves leftover rows in 'processing'.
    const failedQueueIdSet =
      failedChangeDocIds.length > 0 && queueIdsByDocument
        ? new Set(
            failedChangeDocIds.flatMap(
              (docId) => queueIdsByDocument.get(docId)?.changeQueueIds ?? []
            )
          )
        : null
    const failedLeftOver = failedQueueIdSet
      ? plan.leftOver.filter((id) => failedQueueIdSet.has(id))
      : []
    const skippedLeftOver = failedQueueIdSet
      ? plan.leftOver.filter((id) => !failedQueueIdSet.has(id))
      : plan.leftOver

    const settlements: Promise<void>[] = []
    if (failedLeftOver.length > 0) {
      settlements.push(
        ports.settleStatuses(failedLeftOver, {
          status: 'failed',
          error_message: 'Digest change compute failed on final attempt'
        })
      )
    }
    if (skippedLeftOver.length > 0) {
      settlements.push(
        ports.settleStatuses(skippedLeftOver, {
          status: 'skipped',
          error_message: 'Not in any digest mail'
        })
      )
    }
    if (settlements.length > 0) await Promise.all(settlements)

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
 * Send-time Change digest gate: re-checks opt-out and live pad visibility concurrently.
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
  if (reconciled.allowedDocuments.length === payload.documents.length) {
    return { action: 'send', payload }
  }
  if (!reconciled.keptQueueIdsByDoc) {
    return { action: 'send', payload: { ...payload, documents: reconciled.allowedDocuments } }
  }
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
