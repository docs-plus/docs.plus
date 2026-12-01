/**
 * Chat media quota stats backed by the trigger-maintained internal.workspace_media_usage rollup,
 * paginated in SQL and enriched with real DocumentMetadata slugs and titles by exact documentId.
 */

import { z } from 'zod'

import type { PrismaClient } from '../../generated/prisma/client'
import {
  type MediaStorageQuery,
  type WorkspaceMediaStorageStat,
  workspaceMediaStorageStatSchema,
  type WorkspaceMediaStorageSummary,
  workspaceMediaStorageSummarySchema
} from '../../schemas/admin.schema'
import { getSupabaseClient } from '../utils/supabase'

type AdminClient = NonNullable<ReturnType<typeof getSupabaseClient>>

export type { MediaStorageQuery, WorkspaceMediaStorageStat, WorkspaceMediaStorageSummary }

const fleetRowsSchema = z.array(workspaceMediaStorageStatSchema)
const FLEET_PAGE = 1000

type ListResult =
  | {
      status: 'ok'
      summary: WorkspaceMediaStorageSummary
      data: WorkspaceMediaStorageStat[]
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }
  | { status: 'error'; message: string }

type SummaryResult =
  { status: 'ok'; data: WorkspaceMediaStorageSummary } | { status: 'error'; message: string }

/** Used by workerMetricsSampler to publish max workspace usage percent to Prometheus. */
export async function fetchFleetRows(
  supabase: AdminClient
): Promise<
  { status: 'ok'; data: WorkspaceMediaStorageStat[] } | { status: 'error'; message: string }
> {
  const rows: WorkspaceMediaStorageStat[] = []
  for (let from = 0; ; from += FLEET_PAGE) {
    const { data, error } = await supabase
      .rpc('get_all_workspace_media_storage_stats')
      .order('total_bytes', { ascending: false })
      .order('workspace_id', { ascending: true })
      .range(from, from + FLEET_PAGE - 1)
    if (error) return { status: 'error', message: error.message }

    const parsed = fleetRowsSchema.safeParse(data ?? [])
    if (!parsed.success) {
      return { status: 'error', message: 'Invalid media storage fleet payload' }
    }
    rows.push(...parsed.data)
    if (parsed.data.length < FLEET_PAGE) break
  }
  return { status: 'ok', data: rows }
}

export async function getMediaStorageSummary(supabase: AdminClient): Promise<SummaryResult> {
  const { data, error } = await supabase.rpc('get_workspace_media_storage_summary')
  if (error) return { status: 'error', message: error.message }

  const parsed = workspaceMediaStorageSummarySchema.safeParse(data)
  if (!parsed.success) {
    return { status: 'error', message: 'Invalid media storage summary payload' }
  }
  return { status: 'ok', data: parsed.data }
}

interface MediaListRpcRow extends WorkspaceMediaStorageStat {
  total_count: number
}

export async function listMediaStorage(
  supabase: AdminClient,
  prisma: PrismaClient,
  query: MediaStorageQuery
): Promise<ListResult> {
  const page = query.page
  const limit = query.limit
  const offset = (page - 1) * limit

  const [listRes, summaryResult] = await Promise.all([
    supabase.rpc('list_workspace_media_storage', {
      p_search: query.search || null,
      p_sort_by: query.sortBy,
      p_sort_dir: query.sortDir,
      p_limit: limit,
      p_offset: offset
    }),
    getMediaStorageSummary(supabase)
  ])

  if (listRes.error) return { status: 'error', message: listRes.error.message }
  if (summaryResult.status === 'error') return summaryResult

  const rows = (listRes.data ?? []) as MediaListRpcRow[]
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0
  const workspaceIds = rows.map((r) => r.workspace_id)

  // Enrich with real DocumentMetadata.slug and title by exact workspace_id = documentId (#574).
  const metaMap = new Map<string, { slug: string; title: string | null }>()
  if (workspaceIds.length > 0) {
    const docs = await prisma.documentMetadata.findMany({
      where: { documentId: { in: workspaceIds } },
      select: { documentId: true, slug: true, title: true }
    })
    for (const d of docs) {
      metaMap.set(d.documentId, { slug: d.slug, title: d.title })
    }
  }

  const enriched: WorkspaceMediaStorageStat[] = rows.map((r) => {
    const meta = metaMap.get(r.workspace_id)
    return {
      workspace_id: r.workspace_id,
      slug: meta?.slug ?? r.slug,
      name: meta?.title ?? r.name,
      document_slug: meta?.slug ?? null,
      document_title: meta?.title ?? null,
      total_bytes: Number(r.total_bytes),
      object_count: Number(r.object_count),
      quota_bytes: Number(r.quota_bytes),
      usage_percent: Number(r.usage_percent)
    }
  })

  return {
    status: 'ok',
    summary: summaryResult.data,
    data: enriched,
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit)
    }
  }
}
