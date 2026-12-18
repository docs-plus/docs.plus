import type { PrismaClient } from '../../generated/prisma/client'

export const LARGE_HEAD_BYTES = 4 * 1024 * 1024

interface DashboardAggregateRow {
  total: bigint
  trashed: bigint
  private_count: bigint
  read_only_count: bigint
  recently_created: bigint
  total_versions: bigint
  total_head_bytes: bigint
  total_version_bytes: bigint
  large_head_count: bigint
}

export async function getDashboardStats(prisma: PrismaClient) {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const [row] = await prisma.$queryRaw<DashboardAggregateRow[]>`
    SELECT
      COUNT(*) FILTER (WHERE "deletedAt" IS NULL)::bigint AS total,
      COUNT(*) FILTER (WHERE "deletedAt" IS NOT NULL)::bigint AS trashed,
      COUNT(*) FILTER (WHERE "deletedAt" IS NULL AND "isPrivate" = true)::bigint AS private_count,
      COUNT(*) FILTER (WHERE "deletedAt" IS NULL AND "readOnly" = true)::bigint AS read_only_count,
      COUNT(*) FILTER (WHERE "deletedAt" IS NULL AND "createdAt" >= ${sevenDaysAgo})::bigint AS recently_created,
      COALESCE(SUM("versionCount") FILTER (WHERE "deletedAt" IS NULL), 0)::bigint AS total_versions,
      COALESCE(SUM("headBytes") FILTER (WHERE "deletedAt" IS NULL), 0)::bigint AS total_head_bytes,
      COALESCE(SUM("totalVersionBytes") FILTER (WHERE "deletedAt" IS NULL), 0)::bigint AS total_version_bytes,
      COUNT(*) FILTER (WHERE "deletedAt" IS NULL AND "headBytes" >= ${LARGE_HEAD_BYTES})::bigint AS large_head_count
    FROM "DocumentMetadata"
  `

  const total = Number(row?.total ?? 0n)
  const totalVersions = Number(row?.total_versions ?? 0n)

  return {
    documents: {
      total,
      trashed: Number(row?.trashed ?? 0n),
      private: Number(row?.private_count ?? 0n),
      readOnly: Number(row?.read_only_count ?? 0n),
      totalVersions,
      recentlyCreated: Number(row?.recently_created ?? 0n),
      avgVersionsPerDoc: total > 0 ? Math.round(totalVersions / total) : 0,
      totalHeadBytes: Number(row?.total_head_bytes ?? 0n),
      totalVersionBytes: Number(row?.total_version_bytes ?? 0n),
      largeHeadCount: Number(row?.large_head_count ?? 0n)
    },
    refreshedAt: new Date().toISOString()
  }
}

export async function getUserDocumentCountsForIds(
  prisma: PrismaClient,
  userIds: string[]
): Promise<Map<string, number>> {
  if (userIds.length === 0) return new Map()
  const counts = await prisma.documentMetadata.groupBy({
    by: ['ownerId'],
    _count: { id: true },
    where: { ownerId: { in: userIds }, deletedAt: null }
  })

  const result = new Map<string, number>()
  counts.forEach((row) => {
    if (row.ownerId) result.set(row.ownerId, row._count.id)
  })
  return result
}

export async function getDocumentCreationTrend(prisma: PrismaClient, days: number) {
  const clamped = Math.min(Math.max(days, 1), 90)
  const rows = await prisma.$queryRaw<{ day: string; documents: bigint }[]>`
    WITH series AS (
      SELECT generate_series(
        ((now() AT TIME ZONE 'utc')::date - (${clamped}::int - 1))::timestamp,
        ((now() AT TIME ZONE 'utc')::date)::timestamp,
        interval '1 day'
      )::date AS d
    ),
    counts AS (
      SELECT "createdAt"::date AS created_day, COUNT(*)::bigint AS cnt
      FROM "DocumentMetadata"
      WHERE "deletedAt" IS NULL
        AND "createdAt" >= ((now() AT TIME ZONE 'utc')::date - (${clamped}::int - 1))::timestamp
      GROUP BY 1
    )
    SELECT to_char(s.d, 'YYYY-MM-DD') AS day, COALESCE(c.cnt, 0)::bigint AS documents
    FROM series s
    LEFT JOIN counts c ON c.created_day = s.d
    ORDER BY s.d ASC
  `
  return rows.map((r) => ({ day: r.day, documents: Number(r.documents) }))
}

export async function getSentLogCounts7d(prisma: PrismaClient) {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const [emailQueued7d, pushQueued7d] = await Promise.all([
    prisma.emailSentLog.count({ where: { sentAt: { gte: sevenDaysAgo } } }),
    prisma.pushSentLog.aggregate({
      where: { sentAt: { gte: sevenDaysAgo } },
      _count: { _all: true },
      _sum: { subscriptionCount: true }
    })
  ])
  return {
    emailSent7d: emailQueued7d,
    pushJobs7d: pushQueued7d._count._all,
    pushDeliveries7d: pushQueued7d._sum.subscriptionCount ?? 0
  }
}
