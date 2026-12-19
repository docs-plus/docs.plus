import type { Prisma } from '../generated/prisma/client'
import { claimUniqueSlugInTx, normalizeCreateSlug } from './slug'

export interface FirstSaveMetadataParams {
  documentId: string
  slug: string
  title: string
  ownerId?: string | null
  email?: string | null
}

/** Normalizes a context slug for first-save metadata, falling back to `documentId` and avoiding reserved routes. */
export const resolveBaseSaveSlug = (slug: string | undefined, documentId: string): string =>
  normalizeCreateSlug(slug, documentId)

/**
 * Upserts first-save `DocumentMetadata` under a caller-chosen slug inside an
 * active `persistSnapshot` transaction. Slug-collision retry (`withUniqueSlug`)
 * belongs outside the transaction so a `P2002` cannot abort it into `25P02`.
 */
export async function upsertFirstSaveMetadata(
  tx: Prisma.TransactionClient,
  params: FirstSaveMetadataParams
): Promise<string> {
  const existing = await tx.documentMetadata.findUnique({
    where: { documentId: params.documentId },
    select: { slug: true }
  })
  if (existing) return existing.slug

  await claimUniqueSlugInTx(tx, params.slug, params.documentId)

  const row = await tx.documentMetadata.create({
    data: {
      documentId: params.documentId,
      slug: params.slug,
      title: params.title,
      description: params.title,
      ownerId: params.ownerId,
      email: params.email,
      keywords: ''
    },
    select: { slug: true }
  })
  return row.slug
}
