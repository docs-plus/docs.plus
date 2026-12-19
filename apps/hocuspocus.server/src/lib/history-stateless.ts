import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import type {
  HistoryListResult,
  HistoryVersionMeta,
  WsHistoryReadPort
} from '../modules/ws-protocol'
import type { VersionTrigger } from '../types'
import {
  type LoadMaskedAiAuthorIds,
  loadMaskedAiAuthorIds as defaultLoadMaskedAiAuthorIds,
  projectVisibleViaApp,
  resolveMaskedAiAuthorsSafe
} from './aiProvenanceMask'
import type { ClientAuthorBinding } from './client-authors'
import { resolveDocumentAnchor } from './documentAnchor'
import { createHistorySectionReader } from './historySection'
import { sectionChangeCache, sectionTimelineCache } from './historySectionCache'
import { wsLogger } from './logger'
import { prisma } from './prisma'
import {
  distinctUserIds,
  getOwnerProfiles,
  type ProfileLite,
  resolveProfileRecordSafe
} from './profiles'

/** One sidebar page. The document bytes stay on `history.watch`. */
const HISTORY_LIST_PAGE = 50

const VERSION_META_SELECT = {
  version: true,
  commitMessage: true,
  trigger: true,
  triggeredBy: true,
  viaApp: true,
  contributors: true,
  createdAt: true
} as const

type RawVersionMetaRow = Omit<HistoryVersionMeta, 'trigger' | 'viaApp'> & {
  trigger: string | null
  viaApp: string | null
}

const toVersionMeta = (
  row: RawVersionMetaRow,
  viewerUserId: string | null,
  maskedAuthorIds: ReadonlySet<string>
): HistoryVersionMeta => ({
  version: row.version,
  commitMessage: row.commitMessage,
  trigger: row.trigger as VersionTrigger | null,
  triggeredBy: row.triggeredBy,
  viaApp: projectVisibleViaApp(row, viewerUserId, maskedAuthorIds),
  contributors: row.contributors,
  createdAt: row.createdAt
})

// Attribution is decoration on the payload the whole sidebar is built from, so
// a profile-service outage degrades to bare uids. A throw here would surface as
// history_failed and blank the client's list.
const resolveProfiles = (userIds: string[]): Promise<Record<string, ProfileLite>> =>
  resolveProfileRecordSafe(userIds, getOwnerProfiles, wsLogger, 'History attribution lookup failed')

/** Process singleton for `history.section`, wired here so `historySection.ts` stays Prisma-free. */
export const historySection = createHistorySectionReader({
  prisma,
  cache: sectionChangeCache,
  timelineCache: sectionTimelineCache,
  resolveProfiles,
  loadMaskedAiAuthorIds: defaultLoadMaskedAiAuthorIds,
  logger: wsLogger
})

export interface WsHistoryReadPortDeps {
  prisma: PrismaClient
  resolveProfiles: (userIds: string[]) => Promise<Record<string, ProfileLite>>
  loadMaskedAiAuthorIds: LoadMaskedAiAuthorIds
  logger: Pick<Logger, 'warn'>
}

export const createWsHistoryReadPort = (deps: WsHistoryReadPortDeps): WsHistoryReadPort => {
  const resolveBindings = async (documentId: string): Promise<ClientAuthorBinding[]> => {
    try {
      const rows = await deps.prisma.documentClientAuthor.findMany({
        where: { documentId },
        select: { clientId: true, userId: true, isAnonymous: true }
      })
      return rows.map((row) => ({
        clientId: Number(row.clientId),
        userId: row.userId,
        isAnonymous: row.isAnonymous
      }))
    } catch (error) {
      deps.logger.warn({ err: error, documentId }, 'History client-author lookup failed')
      return []
    }
  }

  return {
    async listVersions({
      documentId,
      beforeVersion,
      since,
      viewerUserId = null
    }): Promise<HistoryListResult> {
      const sinceMs = typeof since === 'string' ? Date.parse(since) : Number.NaN

      const [pageRows, clientAuthors, anchorResult] = await Promise.all([
        deps.prisma.documents.findMany({
          where: {
            documentId,
            ...(beforeVersion !== undefined ? { version: { lt: beforeVersion } } : {})
          },
          orderBy: { version: 'desc' },
          take: HISTORY_LIST_PAGE + 1,
          select: VERSION_META_SELECT
        }),
        resolveBindings(documentId),
        // Last left can sit below this page, so the reply names it separately.
        // When retention took every earlier row, the oldest row stands in.
        beforeVersion === undefined && Number.isFinite(sinceMs)
          ? resolveDocumentAnchor(deps.prisma, documentId, new Date(sinceMs), {
              fallbackToOldest: true,
              select: VERSION_META_SELECT
            })
          : Promise.resolve({ anchor: null, baselinePruned: false })
      ])

      const hasMore = pageRows.length > HISTORY_LIST_PAGE
      const rows = pageRows.slice(0, HISTORY_LIST_PAGE)
      const nextBefore = rows[rows.length - 1]?.version
      const rawAnchor = anchorResult.anchor
      const allRawRows = rawAnchor ? [...rows, rawAnchor] : rows

      // Include `anchor` user IDs beside the page rows so an off-page baseline still resolves names.
      const profileIds = new Set(distinctUserIds(allRawRows))
      for (const binding of clientAuthors) {
        if (!binding.isAnonymous) profileIds.add(binding.userId)
      }

      const [profiles, maskedAuthorIds] = await Promise.all([
        deps.resolveProfiles([...profileIds]),
        resolveMaskedAiAuthorsSafe(allRawRows, viewerUserId, {
          loadMaskedAiAuthorIds: deps.loadMaskedAiAuthorIds,
          logger: deps.logger,
          logMessage: 'History AI provenance mask lookup failed; masking to AI'
        })
      ])

      const anchor = rawAnchor ? toVersionMeta(rawAnchor, viewerUserId, maskedAuthorIds) : null
      const versions = rows.map((row) => toVersionMeta(row, viewerUserId, maskedAuthorIds))

      return {
        versions,
        hasMore,
        ...(hasMore && nextBefore !== undefined ? { nextBefore } : {}),
        ...(beforeVersion !== undefined ? { beforeVersion } : {}),
        ...(anchor ? { anchor } : {}),
        profiles,
        clientAuthors
      }
    },

    async readVersionSnapshot({ documentId, version }) {
      return deps.prisma.documents.findFirst({
        where: { documentId, version },
        select: { data: true, version: true, commitMessage: true, createdAt: true }
      })
    }
  }
}

export const wsHistoryReadPort: WsHistoryReadPort = createWsHistoryReadPort({
  prisma,
  resolveProfiles,
  loadMaskedAiAuthorIds: defaultLoadMaskedAiAuthorIds,
  logger: wsLogger
})
