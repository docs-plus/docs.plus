import type {
  HistoryListResult,
  HistoryVersionMeta,
  WsHistoryReadPort
} from '../modules/ws-protocol'
import type { VersionTrigger } from '../types'
import type { ClientAuthorBinding } from './client-authors'
import { resolveDocumentAnchor } from './documentAnchor'
import { createHistorySectionReader } from './historySection'
import { sectionChangeCache, sectionTimelineCache } from './historySectionCache'
import { wsLogger } from './logger'
import { prisma } from './prisma'
import { distinctUserIds, getOwnerProfiles, type ProfileLite } from './profiles'

/** One sidebar page. The document bytes stay on `history.watch`. */
const HISTORY_LIST_PAGE = 50

const VERSION_META_SELECT = {
  version: true,
  commitMessage: true,
  trigger: true,
  triggeredBy: true,
  contributors: true,
  createdAt: true
} as const

type RawVersionMetaRow = Omit<HistoryVersionMeta, 'trigger'> & { trigger: string | null }

const toVersionMeta = (row: RawVersionMetaRow): HistoryVersionMeta => ({
  ...row,
  trigger: row.trigger as VersionTrigger | null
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

/** Process singleton for `history.section`, wired here so `historySection.ts` stays Prisma-free. */
export const historySection = createHistorySectionReader({
  prisma,
  cache: sectionChangeCache,
  timelineCache: sectionTimelineCache,
  resolveProfiles,
  logger: wsLogger
})

export const wsHistoryReadPort: WsHistoryReadPort = {
  async listVersions({ documentId, beforeVersion, since }): Promise<HistoryListResult> {
    const sinceMs = typeof since === 'string' ? Date.parse(since) : Number.NaN

    const [pageRows, clientAuthors, anchorResult] = await Promise.all([
      prisma.documents.findMany({
        where: {
          documentId,
          ...(beforeVersion !== undefined ? { version: { lt: beforeVersion } } : {})
        },
        orderBy: { version: 'desc' },
        take: HISTORY_LIST_PAGE + 1,
        select: VERSION_META_SELECT
      }),
      resolveClientAuthorBindings(documentId),
      // Last left can sit below this page, so the reply names it separately.
      // When retention took every earlier row, the oldest row stands in.
      beforeVersion === undefined && Number.isFinite(sinceMs)
        ? resolveDocumentAnchor(prisma, documentId, new Date(sinceMs), {
            fallbackToOldest: true,
            select: VERSION_META_SELECT
          })
        : Promise.resolve({ anchor: null, baselinePruned: false })
    ])

    const hasMore = pageRows.length > HISTORY_LIST_PAGE
    const rows = pageRows.slice(0, HISTORY_LIST_PAGE)
    const nextBefore = rows[rows.length - 1]?.version
    const anchor = anchorResult.anchor ? toVersionMeta(anchorResult.anchor) : null
    const versions = rows.map(toVersionMeta)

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
    }
  },

  async readVersionSnapshot({ documentId, version }) {
    return prisma.documents.findFirst({
      where: { documentId, version },
      select: { data: true, version: true, commitMessage: true, createdAt: true }
    })
  }
}
