import { isUsableTocId } from '@docs.plus/doc-diff'

import type { PrismaClient } from '../generated/prisma/client'
import { MAX_VERSION_NUMBER } from '../modules/document-versions/types'
import type { VersionTrigger } from '../types'
import type { HistoryPayload } from '../types/document.types'
import type { ClientAuthorBinding } from './client-authors'
import { resolveDocumentAnchor } from './documentAnchor'
import { wsLogger } from './logger'
import { prisma } from './prisma'
import { distinctUserIds, getOwnerProfiles, type ProfileLite } from './profiles'
import {
  createSectionReadLimiter,
  type SectionChangeCache,
  sectionChangeCache,
  sectionChangeCacheKey,
  type SectionReadLimiter
} from './sectionChangeCache'
import {
  diffSectionPrints,
  evaluateHeadingStatus,
  parseSectionPrints,
  SECTION_SCAN_MAX_ROWS,
  SECTION_SCAN_PAGE_SIZE
} from './sectionPrints'
import { toBufferView } from './ydoc'

/** Metadata rows for the version sidebar (no Yjs payload). */
export type HistoryVersionMeta = {
  version: number
  commitMessage: string | null
  trigger: VersionTrigger | null
  triggeredBy: string | null
  contributors: string[]
  createdAt: Date
}

/** Full row for editor hydration (base64 Yjs). */
export type HistorySnapshot = {
  data: string
  version: number
  commitMessage: string | null
  createdAt: Date
}

/** One sidebar page. The document bytes stay on `history.watch`. */
const HISTORY_LIST_PAGE = 50

/** Sidebar list. Rows carry no bytes; every version loads through watch. */
export type HistoryListResult = {
  versions: HistoryVersionMeta[]
  hasMore: boolean
  beforeVersion?: number
  /** Pass this as the next `beforeVersion`. */
  nextBefore?: number
  /**
   * First page with `since` only. The Anchor for `since`, else the oldest row.
   * It is not added to `versions`, but it can repeat a row that `versions` holds.
   */
  anchor?: HistoryVersionMeta
  /**
   * Uid -> profile side table rather than a profile per row. A handful of
   * authors repeat across the page.
   */
  profiles: Record<string, ProfileLite>
  /** Per-document, not per-version (`@@id([documentId, clientId])`), so it ships once beside `profiles`. */
  clientAuthors: ClientAuthorBinding[]
}

export type HistorySectionChangedTocRequest = {
  mode: 'changed-toc'
  documentId: string
  since?: string
}

export type HistorySectionHeadingStatusRequest = {
  mode: 'heading-status'
  documentId: string
  tocId?: string
  since?: string
}

export type HistorySectionRequest =
  HistorySectionChangedTocRequest | HistorySectionHeadingStatusRequest

export type HistorySectionChangedTocReply = {
  mode: 'changed-toc'
  changedTocIds: string[]
  anchorVersion: number | null
  headVersion: number | null
  degraded?: true
}

export type HistorySectionHeadingStatusReply = {
  mode: 'heading-status'
  tocId: string
  status: 'changed' | 'unchanged' | 'unknown'
  changedAt?: string
}

export type HistorySectionReply = HistorySectionChangedTocReply | HistorySectionHeadingStatusReply

export const sectionReadLimiter = createSectionReadLimiter(1, 2)

export interface HeadingScanRow {
  version: number
  createdAt: Date | string
  trigger: string | null
  triggeredBy: string | null
  contributors: string[] | null
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
}

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value))

export type SectionPrismaClient = Pick<PrismaClient, 'documents' | '$queryRaw'>

export interface HistorySectionDeps {
  prisma: SectionPrismaClient
  cache: SectionChangeCache
}

export interface HistorySectionContext {
  connection: object
  userId: string | null
  arrivedAt: number | null
  enabled: boolean
  limiter?: SectionReadLimiter
}

export const degradedTocReply = (
  anchorVersion: number | null = null,
  headVersion: number | null = null
): HistorySectionChangedTocReply => ({
  mode: 'changed-toc',
  changedTocIds: [],
  anchorVersion,
  headVersion,
  degraded: true
})

export const unknownHeadingReply = (tocId: string): HistorySectionHeadingStatusReply => ({
  mode: 'heading-status',
  tocId,
  status: 'unknown'
})

export const sectionFallbackReply = (
  mode: HistorySectionRequest['mode'],
  rawTocId?: string
): HistorySectionReply =>
  mode === 'changed-toc'
    ? degradedTocReply()
    : unknownHeadingReply(isUsableTocId(rawTocId) ? rawTocId : '')

/**
 * Factory for `history.section` (`changed-toc` & `heading-status`) with injectable
 * Prisma + LRU cache so unit tests exercise every branch with zero infra.
 */
export const createHistorySectionHandler = (deps: HistorySectionDeps) => {
  const { prisma: db, cache } = deps

  const handleChangedToc = async (
    documentId: string,
    sinceDate: Date
  ): Promise<HistorySectionChangedTocReply> => {
    const [{ anchor }, head] = await Promise.all([
      resolveDocumentAnchor(db, documentId, sinceDate, {
        fallbackToOldest: true,
        select: { version: true, createdAt: true }
      }),
      db.documents.findFirst({
        where: { documentId },
        orderBy: { version: 'desc' },
        select: { version: true }
      })
    ])

    if (!head) {
      return { mode: 'changed-toc', changedTocIds: [], anchorVersion: null, headVersion: null }
    }
    if (!anchor) {
      return degradedTocReply(null, head.version)
    }
    if (anchor.version >= head.version) {
      return {
        mode: 'changed-toc',
        changedTocIds: [],
        anchorVersion: anchor.version,
        headVersion: head.version
      }
    }

    const cacheKey = sectionChangeCacheKey(documentId, anchor.version, head.version)
    const changedTocIds = await cache.getOrLoad(cacheKey, documentId, async () => {
      const pair = await db.documents.findMany({
        where: {
          documentId,
          version: { in: [anchor.version, head.version] }
        },
        select: { version: true, sectionPrints: true }
      })
      const anchorRow = pair.find((row) => row.version === anchor.version)
      const headRow = pair.find((row) => row.version === head.version)
      const anchorPrints = parseSectionPrints(anchorRow?.sectionPrints)
      const headPrints = parseSectionPrints(headRow?.sectionPrints)
      if (!anchorPrints || !headPrints) return null
      return diffSectionPrints(anchorPrints, headPrints)
    })

    if (changedTocIds === null) {
      return degradedTocReply(anchor.version, head.version)
    }

    return {
      mode: 'changed-toc',
      changedTocIds,
      anchorVersion: anchor.version,
      headVersion: head.version
    }
  }

  const handleHeadingStatus = async (
    documentId: string,
    tocId: string,
    sinceDate: Date,
    userId: string,
    arrivedAt: number
  ): Promise<HistorySectionHeadingStatusReply> => {
    const [{ anchor }, head] = await Promise.all([
      resolveDocumentAnchor(db, documentId, sinceDate, {
        fallbackToOldest: true,
        select: { version: true, createdAt: true, sectionPrints: true }
      }),
      db.documents.findFirst({
        where: { documentId },
        orderBy: { version: 'desc' },
        select: { version: true, createdAt: true, sectionPrints: true }
      })
    ])

    const result = await evaluateHeadingStatus({
      tocId,
      userId,
      sinceMs: sinceDate.getTime(),
      arrivedAtMs: arrivedAt,
      anchor: anchor
        ? {
            version: anchor.version,
            createdAt: toDate(anchor.createdAt),
            sectionPrints: anchor.sectionPrints
          }
        : null,
      head: head
        ? {
            version: head.version,
            createdAt: toDate(head.createdAt),
            sectionPrints: head.sectionPrints
          }
        : null,
      pageSize: SECTION_SCAN_PAGE_SIZE,
      maxRows: SECTION_SCAN_MAX_ROWS,
      fetchPageDesc: async (cursorMaxVersion, pageSize) => {
        const page = await db.$queryRaw<HeadingScanRow[]>`
          SELECT
            version,
            "createdAt",
            trigger,
            "triggeredBy",
            contributors,
            ("sectionPrints" IS NOT NULL) AS "hasPrints",
            ("sectionPrints"->>'v') AS "printVersion",
            ("sectionPrints"->'s'->>${tocId}) AS "sectionPrint"
          FROM "Documents"
          WHERE "documentId" = ${documentId}
            AND version > ${anchor!.version}
            AND version <= ${cursorMaxVersion}
          ORDER BY version DESC
          LIMIT ${pageSize}
        `
        return page.map((row) => ({
          version: row.version,
          createdAt: toDate(row.createdAt),
          trigger: row.trigger,
          triggeredBy: row.triggeredBy,
          contributors: Array.isArray(row.contributors) ? row.contributors : [],
          hasPrints: row.hasPrints,
          printVersion: row.printVersion,
          sectionPrint: row.sectionPrint
        }))
      }
    })

    return {
      mode: 'heading-status',
      tocId,
      status: result.status,
      ...(result.changedAt ? { changedAt: result.changedAt } : {})
    }
  }

  return async (
    request: HistorySectionRequest,
    ctx: HistorySectionContext
  ): Promise<HistorySectionReply> => {
    const limiter = ctx.limiter ?? sectionReadLimiter
    const sinceMs = typeof request.since === 'string' ? Date.parse(request.since) : Number.NaN

    if (request.mode === 'changed-toc') {
      if (!ctx.enabled || !ctx.userId || !Number.isFinite(sinceMs)) {
        return degradedTocReply()
      }
      const release = limiter.tryAcquire(ctx.connection)
      if (!release) return degradedTocReply()
      try {
        return await handleChangedToc(request.documentId, new Date(sinceMs))
      } finally {
        release()
      }
    }

    const tocId = isUsableTocId(request.tocId) ? request.tocId : ''
    if (
      !tocId ||
      !ctx.enabled ||
      !ctx.userId ||
      !Number.isFinite(sinceMs) ||
      typeof ctx.arrivedAt !== 'number' ||
      !Number.isFinite(ctx.arrivedAt)
    ) {
      return unknownHeadingReply(tocId)
    }

    const release = limiter.tryAcquire(ctx.connection)
    if (!release) return unknownHeadingReply(tocId)
    try {
      return await handleHeadingStatus(
        request.documentId,
        tocId,
        new Date(sinceMs),
        ctx.userId,
        ctx.arrivedAt
      )
    } finally {
      release()
    }
  }
}

export const handleHistorySection = createHistorySectionHandler({
  prisma,
  cache: sectionChangeCache
})

// Attribution is decoration on the payload the whole sidebar is built from, so
// a profile-service outage degrades to bare uids. A throw here would surface as
// history_failed and blank the client's list.
const resolveProfiles = async (userIds: string[]): Promise<Record<string, ProfileLite>> => {
  if (userIds.length === 0) return {}
  try {
    const profiles = await getOwnerProfiles(userIds)
    return Object.fromEntries(profiles.map((profile) => [profile.id, profile]))
  } catch (error) {
    wsLogger.warn({ err: error, count: userIds.length }, 'History attribution lookup failed')
    return {}
  }
}

// Same posture as resolveProfiles: bindings decorate the payload, and a throw here
// would surface as history_failed and blank the client's whole list. Uncapped on
// purpose — a cap turns real writers into "Not recorded" with no signal.
const resolveClientAuthorBindings = async (documentId: string): Promise<ClientAuthorBinding[]> => {
  try {
    const rows = await prisma.documentClientAuthor.findMany({
      where: { documentId },
      select: { clientId: true, userId: true, isAnonymous: true }
    })
    return rows.map((row) => ({
      clientId: Number(row.clientId),
      userId: row.userId,
      isAnonymous: row.isAnonymous
    }))
  } catch (error) {
    wsLogger.warn({ err: error, documentId }, 'History client-author lookup failed')
    return []
  }
}

function toSnapshot(doc: {
  data: Buffer | Uint8Array
  version: number
  commitMessage: string | null
  createdAt: Date
}): HistorySnapshot {
  return {
    data: toBufferView(doc.data).toString('base64'),
    version: doc.version,
    commitMessage: doc.commitMessage,
    createdAt: doc.createdAt
  }
}

// `Documents.version` is int4, so only 1..MAX_VERSION_NUMBER can name a row.
export const toVersion = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_VERSION_NUMBER
    ? value
    : undefined

/** Returned in place of a snapshot when `admitWatch` refuses the bytes. */
export const WATCH_RATE_LIMITED = Symbol('watch-rate-limited')

/** Document version history over the Hocuspocus stateless channel. */
export async function handleHistoryStateless(
  payload: HistoryPayload & { type: 'history.list' | 'history.watch' },
  options: { admitWatch: (encodedBytes: number) => boolean }
): Promise<unknown> {
  const { type, documentId } = payload

  switch (type) {
    case 'history.list': {
      const beforeVersion = toVersion(payload.beforeVersion)
      const sinceMs = typeof payload.since === 'string' ? Date.parse(payload.since) : Number.NaN
      const versionSelect = {
        version: true,
        commitMessage: true,
        trigger: true,
        triggeredBy: true,
        contributors: true,
        createdAt: true
      } as const

      const [pageRows, clientAuthors, anchorResult] = await Promise.all([
        prisma.documents.findMany({
          where: {
            documentId,
            ...(beforeVersion !== undefined ? { version: { lt: beforeVersion } } : {})
          },
          orderBy: { version: 'desc' },
          take: HISTORY_LIST_PAGE + 1,
          select: versionSelect
        }),
        resolveClientAuthorBindings(documentId),
        // Last left can sit below this page, so the reply names it separately.
        // When retention took every earlier row, the oldest row stands in.
        beforeVersion === undefined && Number.isFinite(sinceMs)
          ? resolveDocumentAnchor(prisma, documentId, new Date(sinceMs), {
              fallbackToOldest: true,
              select: versionSelect
            })
          : Promise.resolve({ anchor: null, baselinePruned: false })
      ])

      const hasMore = pageRows.length > HISTORY_LIST_PAGE
      const rows = pageRows.slice(0, HISTORY_LIST_PAGE)
      const nextBefore = rows[rows.length - 1]?.version
      const anchor: HistoryVersionMeta | null = anchorResult.anchor
        ? {
            ...anchorResult.anchor,
            trigger: anchorResult.anchor.trigger as VersionTrigger | null
          }
        : null

      const versions: HistoryVersionMeta[] = rows.map((row) => ({
        ...row,
        trigger: row.trigger as VersionTrigger | null
      }))

      // Include `anchor` user IDs beside the page rows so an off-page baseline still resolves names.
      const profileIds = new Set(distinctUserIds(anchor ? [...versions, anchor] : versions))
      for (const binding of clientAuthors) {
        if (!binding.isAnonymous) profileIds.add(binding.userId)
      }

      return {
        versions,
        hasMore,
        ...(hasMore && nextBefore !== undefined ? { nextBefore } : {}),
        ...(beforeVersion !== undefined ? { beforeVersion } : {}),
        ...(anchor ? { anchor } : {}),
        profiles: await resolveProfiles([...profileIds]),
        clientAuthors
      } satisfies HistoryListResult
    }

    case 'history.watch': {
      const version = toVersion(payload.version)
      if (version === undefined) return null

      const doc = await prisma.documents.findFirst({
        where: { documentId, version },
        select: { data: true, version: true, commitMessage: true, createdAt: true }
      })

      if (!doc) return null

      // Charge the base64 size here, after the read and with no await before
      // the encode. A gate before the read let a burst of frames all pass.
      const encodedBytes = Math.ceil(doc.data.length / 3) * 4
      if (!options.admitWatch(encodedBytes)) return WATCH_RATE_LIMITED

      return toSnapshot(doc)
    }
  }
}
