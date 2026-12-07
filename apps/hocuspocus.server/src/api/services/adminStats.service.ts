import type { PrismaClient } from '../../generated/prisma/client'
import {
  type GeneralAccess,
  resolveGeneralAccess,
  resolveNextAccessFromLegacyFlags
} from '../../lib/documentAccess'
import { isMirrorUnavailableError, transitionDocumentAccess } from '../../lib/documentAccessMirror'
import { adminLogger } from '../../lib/logger'
import { parseSupabaseArray, supabaseUsersArraySchema } from '../../schemas/supabase.schema'
import { getSupabaseClient, supabaseRest } from '../utils/supabase'
import { fetchByIds } from '../utils/supabaseFetchByIds'
import { purgeDocumentFootprint } from './documentPurge.service'

type AdminClient = NonNullable<ReturnType<typeof getSupabaseClient>>

const LARGE_HEAD_BYTES = 4 * 1024 * 1024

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

export interface ListDocumentsParams {
  page: number
  limit: number
  sortBy: 'title' | 'updatedAt' | 'createdAt' | 'versionCount' | 'headBytes'
  sortDir: 'asc' | 'desc'
  search: string
  status: 'live' | 'trash'
  ownerId?: string
}

function sanitizeSearch(input: string): string {
  return input
    .trim()
    .slice(0, 100)
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/[(),]/g, ' ')
}

async function resolveOwnerIdsForSearch(
  supabase: AdminClient | null,
  search: string
): Promise<string[]> {
  if (!supabase || !search.trim()) return []
  const s = sanitizeSearch(search)
  if (!s) return []
  try {
    const { data, error } = await supabase
      .from('users')
      .select('id')
      .or(`username.ilike.%${s}%,email.ilike.%${s}%,full_name.ilike.%${s}%`)
      .limit(50)
    if (error || !Array.isArray(data)) return []
    return data.map((row) => String(row.id))
  } catch (err) {
    adminLogger.warn({ err }, 'Owner search lookup failed; continuing with pad-only search')
    return []
  }
}

export async function listDocuments(prisma: PrismaClient, params: ListDocumentsParams) {
  const { page, limit, sortBy, sortDir, search, status, ownerId } = params
  const skip = (page - 1) * limit
  const supabase = getSupabaseClient()

  const matchedOwnerIds = search && !ownerId ? await resolveOwnerIdsForSearch(supabase, search) : []

  const deletedFilter = status === 'trash' ? { deletedAt: { not: null } } : { deletedAt: null }
  const ownerFilter = ownerId ? { ownerId } : {}
  const searchFilter = search
    ? {
        OR: [
          { title: { contains: search, mode: 'insensitive' as const } },
          { slug: { contains: search, mode: 'insensitive' as const } },
          { description: { contains: search, mode: 'insensitive' as const } },
          { email: { contains: search, mode: 'insensitive' as const } },
          { documentId: { contains: search, mode: 'insensitive' as const } },
          ...(matchedOwnerIds.length > 0 ? [{ ownerId: { in: matchedOwnerIds } }] : [])
        ]
      }
    : {}

  const whereClause = {
    ...deletedFilter,
    ...ownerFilter,
    ...searchFilter
  }

  const orderByField =
    sortBy === 'title' ||
    sortBy === 'createdAt' ||
    sortBy === 'versionCount' ||
    sortBy === 'headBytes'
      ? sortBy
      : 'updatedAt'

  const [documents, total] = await Promise.all([
    prisma.documentMetadata.findMany({
      where: whereClause,
      skip,
      take: limit,
      orderBy: { [orderByField]: sortDir },
      select: {
        id: true,
        slug: true,
        documentId: true,
        title: true,
        description: true,
        generalAccess: true,
        isPrivate: true,
        readOnly: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        ownerId: true,
        email: true,
        versionCount: true,
        headBytes: true,
        totalVersionBytes: true
      }
    }),
    prisma.documentMetadata.count({ where: whereClause })
  ])

  const docsWithDefaults = documents.map((doc) => ({
    id: doc.id,
    docId: doc.slug,
    documentId: doc.documentId,
    title: doc.title,
    headline: doc.description,
    generalAccess: doc.generalAccess,
    isPrivate: doc.isPrivate,
    readOnly: doc.readOnly,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    deletedAt: doc.deletedAt,
    versionCount: doc.versionCount,
    headBytes: doc.headBytes,
    totalVersionBytes: Number(doc.totalVersionBytes),
    ownerId: doc.ownerId,
    ownerEmail: doc.email,
    ownerName: null as string | null,
    ownerAvatarUrl: null as string | null,
    ownerAvatarUpdatedAt: null as string | null,
    memberCount: 0,
    views7d: 0,
    uniqueUsers7d: 0
  }))

  const ownerIds = [...new Set(documents.filter((d) => d.ownerId).map((d) => d.ownerId as string))]
  const documentIds = documents.map((d) => d.documentId)
  const viewStatsKeys = documentIds.map((id) => id.toLowerCase())

  // Parallel Supabase enrichments instead of 3 serial round-trips.
  const [ownersRes, membersRes, viewsRes] = await Promise.allSettled([
    ownerIds.length > 0
      ? fetchByIds('users', 'id', ownerIds, 'id,username,email,avatar_url,avatar_updated_at')
      : Promise.resolve([]),
    supabase && documentIds.length > 0
      ? supabase.rpc('admin_get_document_member_counts', { p_document_ids: documentIds })
      : Promise.resolve({ data: [], error: null }),
    supabase && viewStatsKeys.length > 0
      ? supabase.rpc('get_document_view_stats_batch', { p_slugs: viewStatsKeys })
      : Promise.resolve({ data: [], error: null })
  ])

  if (ownersRes.status === 'fulfilled') {
    const users = parseSupabaseArray(supabaseUsersArraySchema, ownersRes.value)
    if (users) {
      const userMap = new Map(users.map((u) => [u.id, u]))
      docsWithDefaults.forEach((doc) => {
        if (!doc.ownerId) return
        const user = userMap.get(doc.ownerId)
        if (user) {
          doc.ownerName = user.username || user.email?.split('@')[0] || null
          doc.ownerAvatarUrl = user.avatar_url || null
          doc.ownerAvatarUpdatedAt = user.avatar_updated_at || null
        }
      })
    }
  } else {
    adminLogger.error({ err: ownersRes.reason }, 'Failed to fetch owners')
  }

  if (membersRes.status === 'fulfilled') {
    const { data: memberData, error: memberError } = membersRes.value
    if (memberError) {
      adminLogger.error({ err: memberError }, 'RPC admin_get_document_member_counts failed')
    } else if (Array.isArray(memberData)) {
      const memberMap = new Map(
        memberData.map((row: { document_id: string; member_count: number }) => [
          row.document_id,
          row.member_count
        ])
      )
      docsWithDefaults.forEach((doc) => {
        const count = memberMap.get(doc.documentId)
        if (count !== undefined) doc.memberCount = count
      })
    }
  } else {
    adminLogger.error({ err: membersRes.reason }, 'Failed to fetch member counts')
  }

  if (viewsRes.status === 'fulfilled') {
    const { data: viewData, error: viewError } = viewsRes.value
    if (viewError) {
      adminLogger.error({ err: viewError }, 'RPC get_document_view_stats_batch failed')
    } else if (Array.isArray(viewData)) {
      const statsMap = new Map(
        (
          viewData as {
            document_slug: string
            views_7d: number
            unique_users_7d: number
          }[]
        ).map((s) => [s.document_slug, { views7d: s.views_7d, uniqueUsers7d: s.unique_users_7d }])
      )
      docsWithDefaults.forEach((doc) => {
        const stats = statsMap.get(doc.documentId.toLowerCase())
        if (stats) {
          doc.views7d = stats.views7d
          doc.uniqueUsers7d = stats.uniqueUsers7d
        }
      })
    }
  } else {
    adminLogger.error({ err: viewsRes.reason }, 'Failed to fetch view stats')
  }

  return {
    data: docsWithDefaults,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  }
}

export async function getDocumentDetail(
  prisma: PrismaClient,
  supabase: AdminClient | null,
  slug: string
) {
  const doc = await prisma.documentMetadata.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      documentId: true,
      title: true,
      description: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      createdAt: true,
      updatedAt: true,
      deletedAt: true,
      lastOpenedAt: true,
      ownerId: true,
      email: true,
      versionCount: true,
      headBytes: true,
      totalVersionBytes: true
    }
  })
  if (!doc) return null

  const [triggerRows, ownerRes, chatRes, viewRes] = await Promise.allSettled([
    prisma.$queryRaw<{ trigger: string; count: bigint }[]>`
      SELECT COALESCE(trigger, 'autosave') AS trigger, COUNT(*)::bigint AS count
      FROM "Documents"
      WHERE "documentId" = ${doc.documentId}
      GROUP BY 1
      ORDER BY count DESC
    `,
    doc.ownerId && supabase
      ? supabase
          .from('users')
          .select('id, username, email, full_name, avatar_url, avatar_updated_at')
          .eq('id', doc.ownerId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      ? supabase.rpc('get_document_chat_deletion_impact', { p_document_id: doc.documentId })
      : Promise.resolve({ data: null, error: null }),
    supabase
      ? supabase.rpc('get_document_view_stats', { p_document_slug: doc.documentId.toLowerCase() })
      : Promise.resolve({ data: null, error: null })
  ])

  const triggers: Record<string, number> = {}
  if (triggerRows.status === 'fulfilled') {
    for (const r of triggerRows.value) {
      triggers[r.trigger] = Number(r.count)
    }
  }

  const ownerRow =
    ownerRes.status === 'fulfilled' && !ownerRes.value.error ? ownerRes.value.data : null
  const chatImpact =
    chatRes.status === 'fulfilled' && !chatRes.value.error ? chatRes.value.data : null
  const viewStats =
    viewRes.status === 'fulfilled' && !viewRes.value.error ? viewRes.value.data : null

  return {
    id: doc.id,
    slug: doc.slug,
    documentId: doc.documentId,
    title: doc.title,
    description: doc.description,
    generalAccess: doc.generalAccess,
    isPrivate: doc.isPrivate,
    readOnly: doc.readOnly,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    deletedAt: doc.deletedAt,
    lastOpenedAt: doc.lastOpenedAt,
    versionCount: doc.versionCount,
    headBytes: doc.headBytes,
    totalVersionBytes: Number(doc.totalVersionBytes),
    isLargeHead: doc.headBytes >= LARGE_HEAD_BYTES,
    owner: ownerRow
      ? {
          id: ownerRow.id,
          username: ownerRow.username,
          email: ownerRow.email,
          fullName: ownerRow.full_name,
          avatarUrl: ownerRow.avatar_url,
          avatarUpdatedAt: ownerRow.avatar_updated_at
        }
      : doc.ownerId || doc.email
        ? {
            id: doc.ownerId,
            username: null,
            email: doc.email,
            fullName: null,
            avatarUrl: null,
            avatarUpdatedAt: null
          }
        : null,
    saveTriggers: triggers,
    chat: chatImpact ?? {
      hasWorkspace: false,
      channels: 0,
      messages: 0,
      members: 0,
      mediaBytes: 0,
      mediaObjects: 0
    },
    views: viewStats
  }
}

export type UpdateDocumentFlagsResult =
  | {
      status: 'ok'
      before: { generalAccess: GeneralAccess; isPrivate: boolean; readOnly: boolean }
      document: {
        id: number
        docId: string
        title: string | null
        generalAccess: GeneralAccess
        isPrivate: boolean
        readOnly: boolean
        updatedAt: Date
      }
    }
  | { status: 'not_found' }
  | { status: 'conflict'; message: string }
  | { status: 'mirror_unavailable'; message: string }

export async function updateDocumentFlags(
  prisma: PrismaClient,
  id: number,
  updateData: { isPrivate?: boolean; readOnly?: boolean }
): Promise<UpdateDocumentFlagsResult> {
  const target = await prisma.documentMetadata.findUnique({
    where: { id },
    select: { documentId: true }
  })
  if (!target) return { status: 'not_found' }

  try {
    const outcome = await transitionDocumentAccess<
      {
        before: { generalAccess: GeneralAccess; isPrivate: boolean; readOnly: boolean }
        document: { id: number; docId: string; title: string | null; updatedAt: Date }
      },
      Extract<UpdateDocumentFlagsResult, { status: 'not_found' | 'conflict' }>
    >({
      prisma,
      documentId: target.documentId,
      effects: { logger: adminLogger },
      prepare: async (tx) => {
        const existing = await tx.documentMetadata.findUnique({
          where: { id },
          select: {
            id: true,
            documentId: true,
            slug: true,
            title: true,
            generalAccess: true,
            isPrivate: true,
            readOnly: true,
            ownerId: true,
            deletedAt: true,
            updatedAt: true
          }
        })
        if (!existing) return { proceed: false as const, value: { status: 'not_found' as const } }
        if (existing.deletedAt !== null) {
          return {
            proceed: false as const,
            value: {
              status: 'conflict' as const,
              message: 'Cannot change access flags on a trashed document'
            }
          }
        }
        if (
          existing.ownerId === null &&
          (updateData.isPrivate === true || updateData.readOnly === true)
        ) {
          return {
            proceed: false as const,
            value: {
              status: 'conflict' as const,
              message: 'Cannot lock an ownerless document; assign an owner first'
            }
          }
        }

        const prevGeneralAccess = resolveGeneralAccess(existing)
        const next = resolveNextAccessFromLegacyFlags({
          existing,
          isPrivate: updateData.isPrivate,
          readOnly: updateData.readOnly
        })
        const anyFlagChanged =
          next.isPrivate !== existing.isPrivate ||
          next.readOnly !== existing.readOnly ||
          next.generalAccess !== prevGeneralAccess
        const requestedFlagChange =
          updateData.isPrivate !== undefined || updateData.readOnly !== undefined

        const metaResult = {
          before: {
            generalAccess: prevGeneralAccess,
            isPrivate: existing.isPrivate,
            readOnly: existing.readOnly
          },
          document: {
            id: existing.id,
            docId: existing.slug,
            title: existing.title,
            updatedAt: existing.updatedAt
          }
        }

        return {
          proceed: true as const,
          existed: true,
          slug: existing.slug,
          ownerId: existing.ownerId,
          prevGeneralAccess,
          nextGeneralAccess: next.generalAccess,
          repairMirror: requestedFlagChange,
          writeMetadata: async (writeTx, flags) => {
            // Raw SQL so admin flag toggles never bump updatedAt (which resets daysInactive in Stale Audit).
            if (anyFlagChanged) {
              await writeTx.$executeRaw`
                UPDATE "DocumentMetadata"
                SET
                  "generalAccess" = ${flags.generalAccess}::"DocumentGeneralAccess",
                  "isPrivate" = ${flags.isPrivate},
                  "readOnly" = ${flags.readOnly}
                WHERE id = ${id}
              `
            }
            return { result: metaResult, slug: existing.slug, ownerId: existing.ownerId }
          }
        }
      }
    })

    if (outcome.status === 'aborted') return outcome.value
    if (outcome.status === 'grant-limit-exceeded') {
      return { status: 'conflict', message: 'Document grant cap exceeded' }
    }

    return {
      status: 'ok',
      before: outcome.result.before,
      document: {
        ...outcome.result.document,
        generalAccess: outcome.generalAccess,
        isPrivate: outcome.isPrivate,
        readOnly: outcome.readOnly
      }
    }
  } catch (err) {
    if (isMirrorUnavailableError(err)) {
      adminLogger.error({ err, documentId: target.documentId }, 'Access mirror write failed')
      return { status: 'mirror_unavailable', message: 'Failed to sync document access mirror' }
    }
    throw err
  }
}

export async function getDocumentDeletionImpact(prisma: PrismaClient, id: number) {
  const document = await prisma.documentMetadata.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      documentId: true,
      title: true,
      ownerId: true,
      email: true,
      versionCount: true,
      headBytes: true,
      totalVersionBytes: true,
      createdAt: true
    }
  })
  if (!document) return null

  const supabase = getSupabaseClient()
  let workspace: {
    id: string
    channelCount: number
    messageCount: number
    memberCount: number
    mediaBytes: number
    mediaObjects: number
  } | null = null
  let owner: { username: string | null; email: string | null } | null = null

  const [chatRes, ownerRes] = await Promise.allSettled([
    supabase
      ? supabase.rpc('get_document_chat_deletion_impact', { p_document_id: document.documentId })
      : Promise.resolve({ data: null, error: null }),
    document.ownerId
      ? supabaseRest(`users?id=eq.${document.ownerId}&select=username,email`).then((r) =>
          r ? r.json() : []
        )
      : Promise.resolve([])
  ])

  if (chatRes.status === 'fulfilled' && !chatRes.value.error && chatRes.value.data) {
    const c = chatRes.value.data as {
      hasWorkspace: boolean
      channels: number
      messages: number
      members: number
      mediaBytes: number
      mediaObjects: number
    }
    if (c.hasWorkspace) {
      workspace = {
        id: document.documentId,
        channelCount: c.channels,
        messageCount: c.messages,
        memberCount: c.members,
        mediaBytes: c.mediaBytes,
        mediaObjects: c.mediaObjects
      }
    }
  }

  if (ownerRes.status === 'fulfilled' && Array.isArray(ownerRes.value) && ownerRes.value.length) {
    owner = { username: ownerRes.value[0].username, email: ownerRes.value[0].email }
  }
  if (!owner && document.email) owner = { username: null, email: document.email }

  return {
    document: {
      id: document.id,
      slug: document.slug,
      title: document.title,
      versionCount: document.versionCount,
      headBytes: document.headBytes,
      totalVersionBytes: Number(document.totalVersionBytes),
      createdAt: document.createdAt
    },
    owner,
    workspace
  }
}

export async function deleteDocument(prisma: PrismaClient, id: number, confirmSlug: unknown) {
  const document = await prisma.documentMetadata.findUnique({
    where: { id },
    select: { id: true, slug: true, title: true, documentId: true }
  })
  if (!document) return { status: 'not_found' as const }
  if (confirmSlug !== document.slug) return { status: 'mismatch' as const }

  const { purged } = await purgeDocumentFootprint(prisma, getSupabaseClient(), {
    documentId: document.documentId,
    slug: document.slug,
    scope: { permanent: true }
  })

  return {
    status: 'deleted' as const,
    success: true,
    deleted: { id: document.id, slug: document.slug, title: document.title },
    workspaceDeleted: purged > 0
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
        (now() AT TIME ZONE 'utc')::date - (${clamped} - 1),
        (now() AT TIME ZONE 'utc')::date,
        interval '1 day'
      )::date AS d
    ),
    counts AS (
      SELECT ("createdAt" AT TIME ZONE 'utc')::date AS created_day, COUNT(*)::bigint AS cnt
      FROM "DocumentMetadata"
      WHERE "deletedAt" IS NULL
        AND "createdAt" >= ((now() AT TIME ZONE 'utc')::date - (${clamped} - 1))::timestamptz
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
