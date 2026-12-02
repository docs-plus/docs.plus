import type { PrismaClient } from '../../../generated/prisma/client'
import { resolveDocumentAnchor } from '../../../lib/documentAnchor'
import type { ChangesStore, WindowSummary } from '../types'

/**
 * Projection-only apart from `fetchPairBytes`, the one reader of `data`.
 * `resolveAnchor` preserves `fallbackToOldest: false` (contract in `CLAUDE.md`
 * and `API.md`): a `since` older than surviving rows stays `null`.
 */
export const createChangesStore = (prisma: PrismaClient): ChangesStore => ({
  findMeta: (documentId) =>
    prisma.documentMetadata.findUnique({
      where: { documentId },
      select: { deletedAt: true }
    }),

  resolveAnchor: async (documentId, at) => {
    const { anchor } = await resolveDocumentAnchor(prisma, documentId, at, {
      fallbackToOldest: false
    })
    return anchor
  },

  fetchWindow: async (documentId, afterVersion, toVersion): Promise<WindowSummary> => {
    const rows = await prisma.$queryRaw<WindowSummary[]>`
      WITH win AS (
        SELECT trigger, "triggeredBy", contributors
        FROM "Documents"
        WHERE "documentId" = ${documentId}
          AND version > ${afterVersion}
          AND version <= ${toVersion}
      )
      SELECT
        (SELECT COUNT(*)::int FROM win) AS versions,
        COALESCE(
          (SELECT ARRAY_AGG(DISTINCT trigger) FROM win WHERE trigger IS NOT NULL),
          ARRAY[]::text[]
        ) AS triggers,
        COALESCE(
          (
            SELECT ARRAY_AGG(DISTINCT uid)
            FROM (
              SELECT "triggeredBy" AS uid FROM win WHERE "triggeredBy" IS NOT NULL AND "triggeredBy" <> ''
              UNION
              SELECT unnest(contributors) AS uid FROM win
            ) u
            WHERE uid IS NOT NULL AND uid <> ''
          ),
          ARRAY[]::text[]
        ) AS "userIds"
    `
    const row = rows[0]
    return {
      versions: Number(row?.versions ?? 0),
      triggers: Array.isArray(row?.triggers) ? row.triggers : [],
      userIds: Array.isArray(row?.userIds) ? row.userIds : []
    }
  },

  fetchPairBytes: (ids) =>
    prisma.documents.findMany({
      where: { id: { in: ids } },
      select: { id: true, data: true }
    })
})
