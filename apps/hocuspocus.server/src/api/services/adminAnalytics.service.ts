/**
 * Supabase RPC reads for view and signup analytics, enriched with Prisma titles via the
 * functional index on DocumentMetadata(lower("documentId")).
 */

import { Prisma, type PrismaClient } from '../../generated/prisma/client'
import { getSupabaseClient } from '../utils/supabase'

type AdminClient = NonNullable<ReturnType<typeof getSupabaseClient>>

async function metaMapForSlugs(
  prisma: PrismaClient,
  slugs: string[]
): Promise<Map<string, { title: string | null; slug: string }>> {
  if (slugs.length === 0) return new Map()
  const docs = await prisma.$queryRaw<{ documentId: string; title: string | null; slug: string }[]>`
    SELECT "documentId", title, slug FROM "DocumentMetadata"
    WHERE lower("documentId") IN (${Prisma.join(slugs)})
      AND "deletedAt" IS NULL
  `
  return new Map(docs.map((d) => [d.documentId.toLowerCase(), { title: d.title, slug: d.slug }]))
}

export async function getTopViewedDocuments(
  supabase: AdminClient,
  prisma: PrismaClient,
  limit: number,
  days: number
) {
  const { data, error } = await supabase.rpc('get_top_viewed_documents', {
    p_limit: Math.min(limit, 50),
    p_days: Math.min(days, 90)
  })
  if (error) return { error }

  const rows = (data || []) as {
    document_slug: string
    views: number
    unique_visitors: number
    avg_duration_ms: number
    bounce_rate: number
  }[]
  const metaMap = await metaMapForSlugs(
    prisma,
    rows.map((d) => d.document_slug)
  )
  const enriched = rows.map((d) => {
    const meta = metaMap.get(d.document_slug)
    return {
      ...d,
      views: Number(d.views),
      unique_visitors: Number(d.unique_visitors),
      title: meta?.title || d.document_slug,
      slug: meta?.slug ?? null
    }
  })
  return { data: enriched }
}
