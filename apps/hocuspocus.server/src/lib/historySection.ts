import { diffSectionPrints, isUsableTocId, parseSectionPrints } from '@docs.plus/doc-diff'
import type { Logger } from 'pino'

import { distinctUserIds, toValidVersion } from '../types/document.types'
import {
  type LoadMaskedAiAuthorIds,
  projectVisibleViaApp,
  resolveMaskedAiAuthorsSafe
} from './aiProvenanceMask'
import {
  type CachedTimelinePage,
  createSectionChangeCache,
  createSectionReadLimiter,
  createSectionTimelineCache,
  type SectionChangeCache,
  sectionChangeCacheKey,
  type SectionReadLimiter,
  type SectionTimelineCache,
  sectionTimelineCacheKey
} from './historySectionCache'
import {
  readAnchorAndHead,
  readAnchorPrint,
  readBirthRekeyed,
  readHeadingScanPage,
  readTimelinePage,
  type SectionPrismaClient
} from './historySectionQueries'
import {
  computeSuggestedCompare,
  evaluateSectionTimeline,
  needsAnchorBirthRekeyCheck,
  resolveAnchorFromWindow,
  toTimelineAnchorRow
} from './historySectionTimeline'
import {
  type CheckedBirthVerdict,
  degradedTimelineReply,
  degradedTocReply,
  type HistorySectionChangedTocReply,
  type HistorySectionContext,
  type HistorySectionHeadingStatusReply,
  type HistorySectionReply,
  type HistorySectionRequest,
  type HistorySectionTimelineReply,
  type RawSectionTimelineEntry,
  SECTION_SCAN_MAX_ROWS,
  SECTION_SCAN_PAGE_SIZE,
  SECTION_TIMELINE_PAGE_SIZE,
  type SectionSuggestedCompare,
  type SectionTimelineAnchorRow,
  type SectionTimelineEntry,
  unknownHeadingReply
} from './historySectionTypes'
import { evaluateHeadingStatus } from './historySectionWalk'
import type { ProfileLite } from './profiles'

export {
  createSectionChangeCache,
  createSectionReadLimiter,
  createSectionTimelineCache,
  sectionChangeCache,
  sectionChangeCacheKey,
  sectionTimelineCache,
  sectionTimelineCacheKey
} from './historySectionCache'
export type { SectionPrismaClient } from './historySectionQueries'
export { evaluateSectionTimeline } from './historySectionTimeline'
export {
  type HistorySectionTimelineReply,
  LIVE_VISIT_COMMIT_DELAY_MS,
  sectionFallbackReply,
  type SectionTimelineScanRow
} from './historySectionTypes'
export { isRowBySomeoneElse } from './historySectionWalk'

export interface HistorySectionReader {
  handle(request: HistorySectionRequest, ctx: HistorySectionContext): Promise<HistorySectionReply>
  evictDocument(documentId: string): number
}

export interface HistorySectionReaderDeps {
  prisma: SectionPrismaClient
  cache?: SectionChangeCache
  timelineCache?: SectionTimelineCache
  resolveProfiles?: (userIds: string[]) => Promise<Record<string, ProfileLite>>
  loadMaskedAiAuthorIds?: LoadMaskedAiAuthorIds
  logger?: Pick<Logger, 'warn'>
  maxPerConnection?: number
  maxPerProcess?: number
  timelineMaxPerConnection?: number
  timelineMaxPerProcess?: number
}

export function createHistorySectionReader(deps: HistorySectionReaderDeps): HistorySectionReader {
  const db = deps.prisma
  const cache = deps.cache ?? createSectionChangeCache()
  const timelineCache = deps.timelineCache ?? createSectionTimelineCache()
  const logger = deps.logger
  const limiter = createSectionReadLimiter(deps.maxPerConnection ?? 1, deps.maxPerProcess ?? 2)
  // Strictly isolated from `changed-toc` / `heading-status` so visitor timeline reads never starve them.
  const timelineLimiter = createSectionReadLimiter(
    deps.timelineMaxPerConnection ?? 1,
    deps.timelineMaxPerProcess ?? 2
  )

  const withLimit = async <T extends HistorySectionReply>(
    activeLimiter: SectionReadLimiter,
    request: Pick<HistorySectionRequest, 'documentId' | 'mode'>,
    connection: object,
    fallback: T,
    run: () => Promise<T>
  ): Promise<T> => {
    const release = activeLimiter.tryAcquire(connection)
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

  const resolveProfilesSafe = async (
    entries: readonly RawSectionTimelineEntry[]
  ): Promise<Record<string, ProfileLite>> => {
    if (!deps.resolveProfiles || entries.length === 0) return {}
    const userIds = distinctUserIds(entries)
    if (userIds.length === 0) return {}
    try {
      return await deps.resolveProfiles(userIds)
    } catch (err) {
      logger?.warn({ err, count: userIds.length }, 'Section timeline attribution lookup failed')
      return {}
    }
  }

  // Strictly post-cache: `sectionTimelineCache` stores viewer-agnostic raw `viaApp`
  // strings so every page-1/page-2 hit and miss projects masking for the active viewer.
  const finalizeTimelineReply = async (
    baseReply: CachedTimelinePage['baseReply'],
    suggestedCompare: SectionSuggestedCompare | undefined,
    viewerUserId: string | null
  ): Promise<HistorySectionTimelineReply> => {
    const maskedAuthorIds = await resolveMaskedAiAuthorsSafe(baseReply.entries, viewerUserId, {
      loadMaskedAiAuthorIds: deps.loadMaskedAiAuthorIds,
      logger,
      logMessage: 'Section timeline AI provenance mask lookup failed; masking to AI'
    })
    const entries: SectionTimelineEntry[] = baseReply.entries.map((entry) => ({
      ...entry,
      viaApp: projectVisibleViaApp(entry, viewerUserId, maskedAuthorIds)
    }))
    return suggestedCompare
      ? { ...baseReply, entries, suggestedCompare }
      : { ...baseReply, entries }
  }

  const resolveAnchorWithFallback = async (
    documentId: string,
    tocId: string,
    sinceMs: number,
    anchorWindow: readonly SectionTimelineAnchorRow[] | null,
    windowComplete: boolean,
    formVersion: string | null
  ): Promise<SectionTimelineAnchorRow | null> => {
    if (!Number.isFinite(sinceMs) || !anchorWindow || !formVersion) return null
    const inWindow = resolveAnchorFromWindow(anchorWindow, sinceMs, windowComplete)
    if (inWindow !== null || windowComplete) return inWindow
    return readAnchorPrint(db, documentId, new Date(sinceMs), tocId)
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
        createdAt: row.anchorCreatedAt,
        sectionPrints: row.anchorPrints
      },
      head: {
        version: row.headVersion,
        createdAt: row.headCreatedAt,
        trigger: row.headTrigger,
        triggeredBy: row.headTriggeredBy,
        contributors: row.headContributors,
        sectionPrints: row.headPrints
      },
      pageSize: SECTION_SCAN_PAGE_SIZE,
      maxRows: SECTION_SCAN_MAX_ROWS,
      fetchPageDesc: (cursorMaxVersion, pageSize) =>
        readHeadingScanPage(db, documentId, tocId, anchorVersion, cursorMaxVersion, pageSize)
    })

    return {
      mode: 'heading-status',
      tocId,
      status: result.status,
      ...(result.changedAt ? { changedAt: result.changedAt } : {})
    }
  }

  const handleSectionTimeline = async (
    documentId: string,
    tocId: string,
    beforeVersion: number | undefined,
    sinceMs: number,
    viewerUserId: string | null
  ): Promise<HistorySectionTimelineReply> => {
    const cached = timelineCache.getLatest(documentId, beforeVersion, tocId)
    if (cached) {
      if (beforeVersion !== undefined) {
        return finalizeTimelineReply(cached.baseReply, undefined, viewerUserId)
      }

      const headVersion = cached.baseReply.headVersion
      const anchor = await resolveAnchorWithFallback(
        documentId,
        tocId,
        sinceMs,
        cached.anchorWindow,
        cached.windowComplete,
        cached.formVersion
      )
      const birthCheck = {
        headVersion,
        headPrint: cached.headPrint,
        formVersion: cached.formVersion,
        anchor
      }
      let anchorBirthRekeyed = false
      if (needsAnchorBirthRekeyCheck(birthCheck)) {
        const lowerVersion = birthCheck.anchor.version
        const upperVersion = birthCheck.headVersion
        anchorBirthRekeyed =
          cached.checkedBirth &&
          cached.checkedBirth.lowerVersion === lowerVersion &&
          cached.checkedBirth.upperVersion === upperVersion
            ? cached.checkedBirth.rekeyed
            : await readBirthRekeyed(
                db,
                documentId,
                lowerVersion,
                upperVersion,
                birthCheck.headPrint
              )
      }

      return finalizeTimelineReply(
        cached.baseReply,
        computeSuggestedCompare({
          headVersion,
          headPrint: cached.headPrint,
          formVersion: cached.formVersion,
          entries: cached.baseReply.entries,
          anchor,
          anchorBirthRekeyed
        }),
        viewerUserId
      )
    }

    const readToken = timelineCache.beginRead(documentId)
    try {
      const pageResult = await readTimelinePage(db, documentId, tocId, beforeVersion)
      const { rows } = pageResult
      const formVersion =
        pageResult.page === 1 && rows[0]?.hasPrints && rows[0].printVersion
          ? rows[0].printVersion
          : null
      const windowComplete = rows.length <= SECTION_TIMELINE_PAGE_SIZE
      const anchorWindow =
        pageResult.page === 1 && formVersion ? rows.map(toTimelineAnchorRow) : null
      const resolvedAnchor = await resolveAnchorWithFallback(
        documentId,
        tocId,
        sinceMs,
        anchorWindow,
        windowComplete,
        formVersion
      )

      let checkedBirth: CheckedBirthVerdict | null = null
      let oldestBirthUnverified = false
      const evaluated = await evaluateSectionTimeline({
        tocId,
        rows,
        beforeVersion,
        ...(pageResult.page === 2 ? pageResult.headMeta : undefined),
        sinceMs,
        resolvedAnchor,
        onOldestBirthUnverified: () => {
          oldestBirthUnverified = true
        },
        isBirthRekeyed: async ({ lowerVersion, upperVersion, upperPrint }) => {
          const rekeyed = await readBirthRekeyed(
            db,
            documentId,
            lowerVersion,
            upperVersion,
            upperPrint
          )
          checkedBirth = { lowerVersion, upperVersion, rekeyed }
          return rekeyed
        }
      })

      const { suggestedCompare, ...evaluatedBase } = evaluated
      const baseReply: CachedTimelinePage['baseReply'] = {
        ...evaluatedBase,
        profiles: await resolveProfilesSafe(evaluated.entries)
      }

      // Prevent visitor cache-busting, malformed/unprinted caching, and cross-user birth contamination.
      if (
        !oldestBirthUnverified &&
        baseReply.headVersion !== null &&
        baseReply.coverage !== 'format-mismatch' &&
        baseReply.coverage !== 'unprinted' &&
        (pageResult.hasTocKey || baseReply.entries.length > 0)
      ) {
        timelineCache.set(
          sectionTimelineCacheKey(documentId, baseReply.headVersion, beforeVersion, tocId),
          documentId,
          baseReply.headVersion,
          {
            baseReply,
            formVersion,
            headPrint: pageResult.page === 1 ? (rows[0]?.sectionPrint ?? null) : null,
            anchorWindow,
            windowComplete,
            checkedBirth
          },
          readToken
        )
      }

      return finalizeTimelineReply(baseReply, suggestedCompare, viewerUserId)
    } finally {
      timelineCache.endRead(readToken)
    }
  }

  return {
    async handle(request, ctx) {
      const sinceMs = typeof request.since === 'string' ? Date.parse(request.since) : Number.NaN
      if (request.mode === 'changed-toc') {
        if (!ctx.enabled || !ctx.userId || !Number.isFinite(sinceMs)) return degradedTocReply()
        return withLimit(limiter, request, ctx.connection, degradedTocReply(), () =>
          handleChangedToc(request.documentId, new Date(sinceMs))
        )
      }

      if (request.mode === 'section-timeline') {
        const tocId = isUsableTocId(request.tocId) ? request.tocId : ''
        if (!tocId || ctx.timelineEnabled === false) return degradedTimelineReply(tocId)
        const beforeVersion = toValidVersion(request.beforeVersion)
        if (request.beforeVersion !== undefined && beforeVersion === undefined) {
          return degradedTimelineReply(tocId)
        }
        return withLimit(
          timelineLimiter,
          request,
          ctx.connection,
          degradedTimelineReply(tocId),
          () => handleSectionTimeline(request.documentId, tocId, beforeVersion, sinceMs, ctx.userId)
        )
      }

      const tocId = isUsableTocId(request.tocId) ? request.tocId : ''
      const { userId, arrivedAt } = ctx
      if (
        !tocId ||
        !ctx.enabled ||
        !userId ||
        !Number.isFinite(sinceMs) ||
        arrivedAt === null ||
        !Number.isFinite(arrivedAt)
      ) {
        return unknownHeadingReply(tocId)
      }
      return withLimit(limiter, request, ctx.connection, unknownHeadingReply(tocId), () =>
        handleHeadingStatus(request.documentId, tocId, new Date(sinceMs), userId, arrivedAt)
      )
    },

    evictDocument: (documentId) =>
      cache.evictDocument(documentId) + timelineCache.evictDocument(documentId)
  }
}
