/**
 * Zero-infra `history.section` (`changed-toc` & `heading-status`) seam:
 * bounded LRU cache, per-connection/per-process limiter, 1-RTT MVCC CTE,
 * and stateless router. Pure walk logic lives in `historySectionWalk.ts`.
 */

import { diffSectionPrints, isUsableTocId, parseSectionPrints } from '@docs.plus/doc-diff'
import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import {
  createSectionReadLimiter,
  degradedTocReply,
  evaluateHeadingStatus,
  type HistorySectionChangedTocReply,
  type HistorySectionContext,
  type HistorySectionHeadingStatusReply,
  type HistorySectionReply,
  type HistorySectionRequest,
  SECTION_SCAN_MAX_ROWS,
  SECTION_SCAN_PAGE_SIZE,
  type SectionScanRow,
  unknownHeadingReply
} from './historySectionWalk'

export {
  createSectionReadLimiter,
  type HistorySectionChangedTocReply,
  type HistorySectionChangedTocRequest,
  type HistorySectionContext,
  type HistorySectionHeadingStatusReply,
  type HistorySectionHeadingStatusRequest,
  type HistorySectionReply,
  type HistorySectionRequest,
  isRowBySomeoneElse,
  LIVE_VISIT_COMMIT_DELAY_MS,
  SECTION_SCAN_MAX_ROWS,
  SECTION_SCAN_PAGE_SIZE,
  sectionFallbackReply,
  type SectionReadLimiter,
  type SectionScanRow
} from './historySectionWalk'

export const SECTION_CHANGE_CACHE_MAX_ENTRIES = 500
export const SECTION_CHANGE_CACHE_TTL_MS = 60_000
export const sectionChangeCacheKey = (documentId: string, anchor: number, head: number): string =>
  `${documentId}:${anchor}:${head}`

interface CacheEntry {
  documentId: string
  changedTocIds: string[]
  expiresAt: number
}

export interface SectionChangeCache {
  get: (key: string) => string[] | undefined
  set: (key: string, documentId: string, changedTocIds: readonly string[]) => void
  evictDocument: (documentId: string) => number
  clear: () => void
  size: () => number
}

export interface SectionChangeCacheOptions {
  maxEntries?: number
  ttlMs?: number
  now?: () => number
}

/** Bounded 500-entry 60 s Map LRU caching only `tocId[]` arrays (< 500 KB heap). */
export function createSectionChangeCache(options?: SectionChangeCacheOptions): SectionChangeCache {
  const maxEntries = options?.maxEntries ?? SECTION_CHANGE_CACHE_MAX_ENTRIES
  const ttlMs = options?.ttlMs ?? SECTION_CHANGE_CACHE_TTL_MS
  const now = options?.now ?? Date.now
  const entries = new Map<string, CacheEntry>()

  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expiresAt <= now()) {
        entries.delete(key)
        return undefined
      }
      entries.delete(key)
      entries.set(key, entry)
      return [...entry.changedTocIds]
    },
    set(key, documentId, changedTocIds) {
      if (maxEntries <= 0) return
      entries.delete(key)
      while (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey === undefined) break
        entries.delete(oldestKey)
      }
      entries.set(key, { documentId, changedTocIds: [...changedTocIds], expiresAt: now() + ttlMs })
    },
    evictDocument(documentId) {
      let removed = 0
      for (const [key, entry] of entries) {
        if (entry.documentId === documentId) {
          entries.delete(key)
          removed += 1
        }
      }
      return removed
    },
    clear: () => entries.clear(),
    size: () => entries.size
  }
}

/** Pure in-memory process LRU cache, safe to import from `redis-subscriber.extension.ts`. */
export const sectionChangeCache: SectionChangeCache = createSectionChangeCache()

export type SectionPrismaClient = Pick<PrismaClient, '$queryRaw'>

export interface HistorySectionReader {
  handle(request: HistorySectionRequest, ctx: HistorySectionContext): Promise<HistorySectionReply>
  evictDocument(documentId: string): number
}

export interface HistorySectionReaderDeps {
  prisma: SectionPrismaClient
  cache?: SectionChangeCache
  logger?: Pick<Logger, 'warn'>
  maxPerConnection?: number
  maxPerProcess?: number
}

interface HeadingScanSqlRow {
  version: number
  createdAt: Date | string
  trigger: string | null
  triggeredBy: string | null
  contributors: string[] | null
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
}

interface AnchorAndHeadSqlRow {
  headVersion: number
  headCreatedAt: Date | string
  headTrigger: string | null
  headTriggeredBy: string | null
  headContributors: string[] | null
  headPrints: unknown
  anchorVersion: number | null
  anchorCreatedAt: Date | string | null
  anchorPrints: unknown
}

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value))

/**
 * Single-pass MVCC-consistent Head + Anchor lookup in 1 RTT.
 * Comparing `"createdAt" <= ${sinceDate}` without `::timestamptz` preserves index scans.
 */
const readAnchorAndHead = async (
  db: SectionPrismaClient,
  documentId: string,
  sinceDate: Date
): Promise<AnchorAndHeadSqlRow | null> => {
  const rows = await db.$queryRaw<AnchorAndHeadSqlRow[]>`
    WITH head AS (
      SELECT version, "createdAt", trigger, "triggeredBy", contributors, "sectionPrints"
      FROM "Documents" WHERE "documentId" = ${documentId} ORDER BY version DESC LIMIT 1
    ),
    anchor_exact AS (
      SELECT version, "createdAt", "sectionPrints" FROM "Documents"
      WHERE "documentId" = ${documentId} AND "createdAt" <= ${sinceDate}
      ORDER BY "createdAt" DESC, version DESC LIMIT 1
    ),
    anchor_oldest AS (
      SELECT version, "createdAt", "sectionPrints" FROM "Documents"
      WHERE "documentId" = ${documentId} AND NOT EXISTS (SELECT 1 FROM anchor_exact)
      ORDER BY "createdAt" ASC, version ASC LIMIT 1
    ),
    anchor AS (
      SELECT version, "createdAt", "sectionPrints" FROM anchor_exact
      UNION ALL
      SELECT version, "createdAt", "sectionPrints" FROM anchor_oldest
      LIMIT 1
    )
    SELECT
      h.version AS "headVersion", h."createdAt" AS "headCreatedAt",
      h.trigger AS "headTrigger", h."triggeredBy" AS "headTriggeredBy",
      h.contributors AS "headContributors",
      CASE WHEN a.version < h.version THEN h."sectionPrints" ELSE NULL END AS "headPrints",
      a.version AS "anchorVersion", a."createdAt" AS "anchorCreatedAt",
      CASE WHEN a.version < h.version THEN a."sectionPrints" ELSE NULL END AS "anchorPrints"
    FROM head h LEFT JOIN anchor a ON true
  `
  return rows[0] ?? null
}

/** Creates a bounded, fail-safe `history.section` reader backed by 1-RTT MVCC reads. */
export function createHistorySectionReader(deps: HistorySectionReaderDeps): HistorySectionReader {
  const db = deps.prisma
  const cache = deps.cache ?? createSectionChangeCache()
  const logger = deps.logger
  const limiter = createSectionReadLimiter(deps.maxPerConnection ?? 1, deps.maxPerProcess ?? 2)

  const withLimit = async <T extends HistorySectionReply>(
    request: Pick<HistorySectionRequest, 'documentId' | 'mode'>,
    connection: object,
    fallback: T,
    run: () => Promise<T>
  ): Promise<T> => {
    const release = limiter.tryAcquire(connection)
    if (!release) return fallback
    try {
      return await run()
    } catch (err) {
      logger?.warn(
        { err, documentId: request.documentId, mode: request.mode },
        'Error handling history.section'
      )
      return fallback
    } finally {
      release()
    }
  }

  const handleChangedToc = async (
    documentId: string,
    sinceDate: Date
  ): Promise<HistorySectionChangedTocReply> => {
    const row = await readAnchorAndHead(db, documentId, sinceDate)
    if (!row) {
      return { mode: 'changed-toc', changedTocIds: [], anchorVersion: null, headVersion: null }
    }
    if (row.anchorVersion === null) return degradedTocReply(null, row.headVersion)
    const tocReply = (changedTocIds: string[]): HistorySectionChangedTocReply => ({
      mode: 'changed-toc',
      changedTocIds,
      anchorVersion: row.anchorVersion,
      headVersion: row.headVersion
    })
    if (row.anchorVersion >= row.headVersion) return tocReply([])
    const cacheKey = sectionChangeCacheKey(documentId, row.anchorVersion, row.headVersion)
    const cached = cache.get(cacheKey)
    if (cached !== undefined) return tocReply(cached)
    const anchorPrints = parseSectionPrints(row.anchorPrints)
    const headPrints = parseSectionPrints(row.headPrints)
    const changedTocIds =
      anchorPrints && headPrints ? diffSectionPrints(anchorPrints, headPrints) : null
    if (changedTocIds === null) return degradedTocReply(row.anchorVersion, row.headVersion)
    cache.set(cacheKey, documentId, changedTocIds)
    return tocReply(changedTocIds)
  }

  const handleHeadingStatus = async (
    documentId: string,
    tocId: string,
    sinceDate: Date,
    userId: string,
    arrivedAt: number
  ): Promise<HistorySectionHeadingStatusReply> => {
    const row = await readAnchorAndHead(db, documentId, sinceDate)
    if (!row || row.anchorVersion === null || row.anchorCreatedAt === null) {
      return unknownHeadingReply(tocId)
    }
    const anchorVersion = row.anchorVersion

    const result = await evaluateHeadingStatus({
      tocId,
      userId,
      sinceMs: sinceDate.getTime(),
      arrivedAtMs: arrivedAt,
      anchor: {
        version: anchorVersion,
        createdAt: toDate(row.anchorCreatedAt),
        sectionPrints: row.anchorPrints
      },
      head: {
        version: row.headVersion,
        createdAt: toDate(row.headCreatedAt),
        trigger: row.headTrigger,
        triggeredBy: row.headTriggeredBy,
        contributors: Array.isArray(row.headContributors) ? row.headContributors : [],
        sectionPrints: row.headPrints
      },
      pageSize: SECTION_SCAN_PAGE_SIZE,
      maxRows: SECTION_SCAN_MAX_ROWS,
      fetchPageDesc: async (cursorMaxVersion, pageSize): Promise<SectionScanRow[]> => {
        const page = await db.$queryRaw<HeadingScanSqlRow[]>`
          SELECT version, "createdAt", trigger, "triggeredBy", contributors,
            ("sectionPrints" IS NOT NULL) AS "hasPrints",
            ("sectionPrints"->>'v') AS "printVersion",
            ("sectionPrints"->'s'->>${tocId}) AS "sectionPrint"
          FROM "Documents"
          WHERE "documentId" = ${documentId}
            AND version > ${anchorVersion}::int4 AND version <= ${cursorMaxVersion}::int4
          ORDER BY version DESC LIMIT ${pageSize}::int4
        `
        return page.map((r) => ({
          version: r.version,
          createdAt: toDate(r.createdAt),
          trigger: r.trigger,
          triggeredBy: r.triggeredBy,
          contributors: Array.isArray(r.contributors) ? r.contributors : [],
          hasPrints: r.hasPrints,
          printVersion: r.printVersion,
          sectionPrint: r.sectionPrint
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

  return {
    async handle(request, ctx) {
      const sinceMs = typeof request.since === 'string' ? Date.parse(request.since) : Number.NaN
      if (request.mode === 'changed-toc') {
        if (!ctx.enabled || !ctx.userId || !Number.isFinite(sinceMs)) return degradedTocReply()
        return withLimit(request, ctx.connection, degradedTocReply(), () =>
          handleChangedToc(request.documentId, new Date(sinceMs))
        )
      }

      const tocId = isUsableTocId(request.tocId) ? request.tocId : ''
      const { userId, arrivedAt } = ctx
      if (
        !tocId ||
        !ctx.enabled ||
        !userId ||
        !Number.isFinite(sinceMs) ||
        typeof arrivedAt !== 'number' ||
        !Number.isFinite(arrivedAt)
      ) {
        return unknownHeadingReply(tocId)
      }
      return withLimit(request, ctx.connection, unknownHeadingReply(tocId), () =>
        handleHeadingStatus(request.documentId, tocId, new Date(sinceMs), userId, arrivedAt)
      )
    },

    evictDocument: (documentId) => cache.evictDocument(documentId)
  }
}
