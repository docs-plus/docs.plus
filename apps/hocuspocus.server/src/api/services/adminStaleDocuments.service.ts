/**
 * Stale document audit backed by denormalized DocumentMetadata.versionCount & headBytes
 * (zero Yjs snapshot decodes, zero multi-replica in-memory caches, hard 7-day age floor,
 * live view-stats re-verification before purge).
 */

import { Prisma, type PrismaClient } from '../../generated/prisma/client'
import { chunkIds, mapWithConcurrency } from '../../lib/concurrency'
import { adminLogger } from '../../lib/logger'
import { getServiceRoleClient } from '../../lib/supabase'
import { purgeDocumentFootprint } from './documentPurge.service'

const MAX_STALE_CANDIDATES = 5000
const OWNER_FETCH_CHUNK_SIZE = 100
export const VIEW_STATS_CHUNK_SIZE = 1000
export const VIEW_STATS_CHUNK_CONCURRENCY = 4
export const DRY_RUN_IMPACT_CONCURRENCY = 5
export const MIN_STALE_AGE_DAYS = 7

/**
 * Hard 7-day age & inactivity floor: newly created pads never appear as purgeable ghosts.
 */
export function computeStaleScore(
  views7d: number,
  views30d: number,
  versionCount: number,
  daysInactive: number,
  ageDays: number,
  minAgeDays = MIN_STALE_AGE_DAYS
): { score: number; reason: string } {
  const floor = Math.max(minAgeDays, MIN_STALE_AGE_DAYS)
  if (ageDays < floor || daysInactive < floor) return { score: 0, reason: '' }
  if (views30d === 0 && daysInactive > 90) return { score: 100, reason: 'Truly Abandoned' }
  if (views7d === 0 && versionCount <= 1) return { score: 90, reason: 'Ghost Document' }
  if (views7d === 0 && daysInactive > 30) return { score: 70, reason: 'Declining Interest' }
  if (views7d < 3 && daysInactive > 60) return { score: 50, reason: 'Low Engagement' }
  return { score: 0, reason: '' }
}

interface ViewStat {
  views_7d: number
  views_30d: number
  last_viewed_at?: string | null
}

/**
 * Runs bounded-concurrency work fail-closed (#578, #890): the first error flips the shared
 * abort flag so no remaining items start, and every settled entry is checked so rejected
 * reasons always rethrow instead of silently dropping work.
 */
async function mapFailClosed<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  let aborted = false
  const results = await mapWithConcurrency(
    items,
    concurrency,
    async (item, index) => {
      try {
        return await fn(item, index)
      } catch (err) {
        aborted = true
        throw err
      }
    },
    () => aborted
  )
  const values: R[] = []
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
    values.push(result.value)
  }
  return values
}

async function fetchViewStatsMap(slugs: string[]): Promise<Map<string, ViewStat>> {
  const map = new Map<string, ViewStat>()
  if (slugs.length === 0) return map

  const supabase = getServiceRoleClient()
  if (!supabase) {
    throw new Error('Supabase URL or service role key is not set')
  }

  // POST RPC taking text[] in bounded concurrent chunks (#578, #890).
  // Fail-closed: a failed chunk aborts remaining chunks and rejects the list or purge.
  const chunks = chunkIds(slugs, VIEW_STATS_CHUNK_SIZE)
  const chunkRows = await mapFailClosed(chunks, VIEW_STATS_CHUNK_CONCURRENCY, async (chunk) => {
    const { data, error, status } = await supabase.rpc('get_document_view_stats_batch', {
      p_slugs: chunk
    })
    if (error) {
      throw new Error(`View-stats RPC failed with status ${status}: ${error.message}`)
    }
    return data ?? []
  })

  for (const rows of chunkRows) {
    for (const v of rows) {
      map.set(v.document_slug, {
        views_7d: v.views_7d || 0,
        views_30d: v.views_30d || 0,
        last_viewed_at: v.last_viewed_at || null
      })
    }
  }
  return map
}

interface OwnerInfo {
  username: string | null
  email: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
}

async function fetchOwnerMap(ownerIds: string[]): Promise<Map<string, OwnerInfo>> {
  const map = new Map<string, OwnerInfo>()
  if (ownerIds.length === 0) return map
  try {
    const supabase = getServiceRoleClient()
    if (!supabase) throw new Error('Supabase URL or service-role key is not set')

    await mapFailClosed(
      chunkIds(ownerIds, OWNER_FETCH_CHUNK_SIZE),
      VIEW_STATS_CHUNK_CONCURRENCY,
      async (chunk) => {
        const { data, error } = await supabase
          .from('users')
          .select('id, username, email, avatar_url, avatar_updated_at')
          .in('id', chunk)
        if (error) throw new Error(`Supabase read of users failed: ${error.message}`)
        for (const { id, username, email, avatar_url, avatar_updated_at } of data ?? []) {
          map.set(id, { username, email, avatar_url, avatar_updated_at })
        }
      }
    )
  } catch (err) {
    adminLogger.error({ err }, 'Failed to fetch owners for stale docs')
  }
  return map
}

interface StaleCandidate {
  id: number
  slug: string
  documentId: string
  title: string | null
  ownerId: string | null
  isPrivate: boolean
  readOnly: boolean
  createdAt: Date
  updatedAt: Date
  versionCount: number
  headBytes: number
  totalVersionBytes: bigint
}

async function fetchStaleCandidates(
  prisma: PrismaClient,
  filters: { minAgeDays: number; maxVersions?: number; maxHeadBytes?: number }
): Promise<StaleCandidate[]> {
  const floorDays = Math.max(filters.minAgeDays, MIN_STALE_AGE_DAYS)
  const cutoff = new Date(Date.now() - floorDays * 86400000)

  const where: Prisma.DocumentMetadataWhereInput = {
    deletedAt: null,
    createdAt: { lte: cutoff },
    updatedAt: { lte: cutoff },
    ...(filters.maxVersions !== undefined ? { versionCount: { lte: filters.maxVersions } } : {}),
    ...(filters.maxHeadBytes !== undefined ? { headBytes: { lte: filters.maxHeadBytes } } : {}),
    // Prefilter to documents eligible for at least one scoring rule:
    // versionCount <= 1 (Ghost Document) OR updatedAt older than 30 days.
    OR: [{ versionCount: { lte: 1 } }, { updatedAt: { lte: new Date(Date.now() - 30 * 86400000) } }]
  }

  const rows = await prisma.documentMetadata.findMany({
    where,
    orderBy: { updatedAt: 'asc' },
    take: MAX_STALE_CANDIDATES,
    select: {
      id: true,
      slug: true,
      documentId: true,
      title: true,
      ownerId: true,
      isPrivate: true,
      readOnly: true,
      createdAt: true,
      updatedAt: true,
      versionCount: true,
      headBytes: true,
      totalVersionBytes: true
    }
  })

  if (rows.length >= MAX_STALE_CANDIDATES) {
    adminLogger.warn(
      { cap: MAX_STALE_CANDIDATES },
      'Stale candidate cap hit — list covers only the oldest MAX_STALE_CANDIDATES candidates'
    )
  }
  return rows
}

interface ScoredStaleDoc {
  doc: StaleCandidate
  views7d: number
  views30d: number
  lastViewedAt: string | null
  ageDays: number
  daysInactive: number
  staleScore: number
  staleReason: string
}

async function scoreCandidates(
  candidates: StaleCandidate[],
  minAgeDays: number
): Promise<ScoredStaleDoc[]> {
  if (candidates.length === 0) return []
  const now = Date.now()
  const viewStatsMap = await fetchViewStatsMap(candidates.map((c) => c.documentId.toLowerCase()))

  const scored: ScoredStaleDoc[] = []
  for (const doc of candidates) {
    const viewStat = viewStatsMap.get(doc.documentId.toLowerCase()) || {
      views_7d: 0,
      views_30d: 0,
      last_viewed_at: null
    }
    const ageDays = Math.floor((now - doc.createdAt.getTime()) / 86400000)
    const daysInactive = Math.floor((now - doc.updatedAt.getTime()) / 86400000)
    const { score, reason } = computeStaleScore(
      viewStat.views_7d,
      viewStat.views_30d,
      doc.versionCount,
      daysInactive,
      ageDays,
      minAgeDays
    )
    if (score > 0) {
      scored.push({
        doc,
        views7d: viewStat.views_7d,
        views30d: viewStat.views_30d,
        lastViewedAt: viewStat.last_viewed_at ?? null,
        ageDays,
        daysInactive,
        staleScore: score,
        staleReason: reason
      })
    }
  }
  return scored
}

export async function getStaleSummary(prisma: PrismaClient, minAgeDays = MIN_STALE_AGE_DAYS) {
  const [totalLive, candidates] = await Promise.all([
    prisma.documentMetadata.count({ where: { deletedAt: null } }),
    fetchStaleCandidates(prisma, { minAgeDays })
  ])
  const scored = await scoreCandidates(candidates, minAgeDays)

  let ghostDocs = 0
  let abandoned90d = 0
  let lowEngagement = 0
  let staleTotalBytes = 0n

  for (const s of scored) {
    staleTotalBytes += s.doc.totalVersionBytes
    if (s.staleScore === 100) abandoned90d++
    else if (s.staleScore === 90) ghostDocs++
    else lowEngagement++
  }

  return {
    total_documents: totalLive,
    total_stale: scored.length,
    stale_percentage: totalLive > 0 ? Math.round((scored.length / totalLive) * 100) : 0,
    ghost_docs: ghostDocs,
    abandoned_90d: abandoned90d,
    low_engagement: lowEngagement,
    recoverable_bytes: Number(staleTotalBytes),
    min_age_days: Math.max(minAgeDays, MIN_STALE_AGE_DAYS)
  }
}

export interface StaleListParams {
  page: number
  limit: number
  minScore: number
  minAgeDays: number
  maxVersions?: number
  maxHeadBytes?: number
  sortBy: 'stale_score' | 'version_count' | 'head_bytes' | 'age_days' | 'days_inactive'
  sortDir: 'asc' | 'desc'
}

export interface StaleListItem {
  id: number
  slug: string
  documentId: string
  title: string | null
  ownerId: string | null
  owner_name: string | null
  owner_email: string | null
  owner_avatar_url: string | null
  owner_avatar_updated_at: string | null
  is_private: boolean
  read_only: boolean
  created_at: Date
  updated_at: Date
  version_count: number
  head_bytes: number
  total_version_bytes: number
  views_7d: number
  views_30d: number
  last_viewed_at: string | null
  age_days: number
  days_inactive: number
  stale_score: number
  stale_reason: string
}

export async function listStale(prisma: PrismaClient, params: StaleListParams) {
  const { page, limit, minScore, minAgeDays, maxVersions, maxHeadBytes, sortBy, sortDir } = params

  const candidates = await fetchStaleCandidates(prisma, {
    minAgeDays,
    maxVersions,
    maxHeadBytes
  })
  const allScored = await scoreCandidates(candidates, minAgeDays)
  const filtered = minScore > 0 ? allScored.filter((s) => s.staleScore >= minScore) : allScored

  const dir = sortDir === 'asc' ? 1 : -1
  filtered.sort((a, b) => {
    switch (sortBy) {
      case 'version_count':
        return (a.doc.versionCount - b.doc.versionCount) * dir
      case 'head_bytes':
        return (a.doc.headBytes - b.doc.headBytes) * dir
      case 'age_days':
        return (a.ageDays - b.ageDays) * dir
      case 'days_inactive':
        return (a.daysInactive - b.daysInactive) * dir
      case 'stale_score':
      default:
        return (a.staleScore - b.staleScore || a.daysInactive - b.daysInactive) * dir
    }
  })

  const total = filtered.length
  const totalPages = Math.ceil(total / limit)
  const start = (page - 1) * limit
  const pageItems = filtered.slice(start, start + limit)

  const ownerIds = [
    ...new Set(pageItems.filter((i) => i.doc.ownerId).map((i) => i.doc.ownerId as string))
  ]
  const ownerMap = await fetchOwnerMap(ownerIds)

  const data: StaleListItem[] = pageItems.map((item) => {
    const owner = item.doc.ownerId ? ownerMap.get(item.doc.ownerId) : null
    return {
      id: item.doc.id,
      slug: item.doc.slug,
      documentId: item.doc.documentId,
      title: item.doc.title,
      ownerId: item.doc.ownerId,
      owner_name: owner?.username || owner?.email?.split('@')[0] || null,
      owner_email: owner?.email || null,
      owner_avatar_url: owner?.avatar_url || null,
      owner_avatar_updated_at: owner?.avatar_updated_at || null,
      is_private: item.doc.isPrivate,
      read_only: item.doc.readOnly,
      created_at: item.doc.createdAt,
      updated_at: item.doc.updatedAt,
      version_count: item.doc.versionCount,
      head_bytes: item.doc.headBytes,
      total_version_bytes: Number(item.doc.totalVersionBytes),
      views_7d: item.views7d,
      views_30d: item.views30d,
      last_viewed_at: item.lastViewedAt,
      age_days: item.ageDays,
      days_inactive: item.daysInactive,
      stale_score: item.staleScore,
      stale_reason: item.staleReason
    }
  })

  return {
    data,
    pagination: { page, limit, total, totalPages }
  }
}

/**
 * Re-reads live metadata and live view stats for the requested slugs before deleting (#578).
 * Any view-stats failure rejects the call and purges nothing. Any slug that is newer than the
 * 7-day floor or has gained views since the list loaded is refused.
 */
export async function bulkDeleteStale(prisma: PrismaClient, slugs: string[], dryRun: boolean) {
  const docs = await prisma.documentMetadata.findMany({
    where: { slug: { in: slugs }, deletedAt: null },
    select: {
      id: true,
      slug: true,
      documentId: true,
      title: true,
      ownerId: true,
      isPrivate: true,
      readOnly: true,
      createdAt: true,
      updatedAt: true,
      versionCount: true,
      headBytes: true,
      totalVersionBytes: true
    }
  })

  // Re-verify live view stats + hard 7-day floor on every target slug.
  const currentlyStale = await scoreCandidates(docs, MIN_STALE_AGE_DAYS)
  const staleBySlug = new Map(currentlyStale.map((s) => [s.doc.slug, s.doc]))

  const purgeableDocs: StaleCandidate[] = []
  const failed: { slug: string; error: string }[] = []

  for (const slug of slugs) {
    const match = staleBySlug.get(slug)
    if (match) {
      purgeableDocs.push(match)
    } else {
      failed.push({ slug, error: 'Document is not currently stale' })
    }
  }

  if (failed.length > 0) {
    adminLogger.warn(
      { refused: failed.length, requested: slugs.length },
      'Bulk stale delete refused slugs that are not in the current stale set'
    )
  }

  const supabase = getServiceRoleClient()

  if (dryRun) {
    const impact = await mapFailClosed(purgeableDocs, DRY_RUN_IMPACT_CONCURRENCY, async (doc) => {
      let chat = { channels: 0, messages: 0, members: 0, mediaBytes: 0, mediaObjects: 0 }
      if (supabase) {
        const { data, error } = await supabase.rpc('get_document_chat_deletion_impact', {
          p_document_id: doc.documentId
        })
        if (error) {
          throw new Error(`Chat deletion impact RPC failed: ${error.message}`)
        }
        if (data) chat = data as typeof chat
      }
      return {
        slug: doc.slug,
        title: doc.title,
        versions: doc.versionCount,
        bytes: Number(doc.totalVersionBytes),
        ...chat
      }
    })
    return {
      dryRun: true,
      documentsFound: purgeableDocs.length,
      documents: purgeableDocs.map((d) => ({ slug: d.slug, title: d.title })),
      impact,
      failedDocuments: failed
    }
  }

  let workspacesDeleted = 0
  const deleted: { slug: string; title: string | null }[] = []

  for (const doc of purgeableDocs) {
    try {
      const { purged } = await purgeDocumentFootprint(prisma, supabase, {
        documentId: doc.documentId,
        slug: doc.slug,
        scope: { livePermanent: true }
      })
      if (purged === 0) throw new Error('Purge removed no document row')
      workspacesDeleted++
      deleted.push({ slug: doc.slug, title: doc.title })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      adminLogger.error({ err, slug: doc.slug }, 'Failed to purge stale document')
      failed.push({ slug: doc.slug, error: msg })
    }
  }

  return {
    success: true,
    dryRun: false,
    deleted: deleted.length,
    failed: failed.length,
    workspacesDeleted,
    deletedDocuments: deleted,
    failedDocuments: failed
  }
}
