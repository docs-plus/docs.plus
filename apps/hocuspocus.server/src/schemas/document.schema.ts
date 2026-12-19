import { z } from 'zod'

// Deep path on purpose: the module's `http/schema` is zod-only, so importing it
// here never drags Tiptap or the transformer into this file's consumers.
import { tiptapDocSchema } from '../modules/document-content/http/schema'

// Strict charset blocks path-separator / traversal sequences before the id
// ever reaches the filesystem (defense-in-depth with the storage-root check).
export const documentIdField = z
  .string()
  .min(1, 'Document ID is required')
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid document ID')

const plainTitle = (title: string): string => {
  let out = title
  let prev: string
  do {
    prev = out
    out = out.replace(/<[^>]*>/g, '')
  } while (out !== prev)
  return out
}

export const createDocumentSchema = z.object({
  title: z.string().transform(plainTitle).pipe(z.string().min(1, 'Title is required')),
  slug: z.string().min(1, 'Slug is required'),
  description: z.string().optional().default(''),
  keywords: z.array(z.string()).optional().default([]),
  // Service-role only — a user JWT presenting either field gets a 403.
  content: tiptapDocSchema.optional(),
  ownerId: z.string().optional()
})

export const docIdParamSchema = z.object({ docId: documentIdField })
export const documentIdParamSchema = z.object({ documentId: documentIdField })

export const checkSlugQuerySchema = z.object({
  name: z.string().min(1, 'Link name is required').max(120)
})

export const renameSlugBodySchema = z.object({
  name: z.string().min(1, 'Link name is required').max(120)
})

export const updateDocumentMetadataSchema = z.object({
  title: z.string().transform(plainTitle).optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  readOnly: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
  // URL slug for anchoring a draft on its first metadata write; used only when the
  // row is created (see updateDocument). Ignored on update — never renames a doc.
  slug: z.string().optional()
})

export const documentQuerySchema = z.object({
  title: z.string().optional(),
  keywords: z.string().optional(),
  description: z.string().optional(),
  // Owner list filter; must equal the token subject.
  ownerId: z.string().uuid().optional(),
  // Trash view — the owner's soft-deleted docs, auto-scoped to the token subject.
  deleted: z.enum(['true', 'false']).optional(),
  // Settings list scope. No default: absent keeps the legacy owner or fleet list.
  scope: z.enum(['all', 'owned', 'shared', 'joined']).optional(),
  // Allowlisted sort — maps to a fixed Prisma orderBy in the service.
  sort: z
    .enum(['updatedAt_desc', 'createdAt_desc', 'lastOpenedAt_desc', 'title_asc', 'title_desc'])
    .optional()
    .default('updatedAt_desc'),
  limit: z.string().optional().default('10'),
  offset: z.string().optional().default('0')
})

export const userIdQuerySchema = z.object({
  userId: z.string().optional()
})

export const DOCUMENT_TITLES_MAX_IDS = 50

export const documentTitlesQuerySchema = z.object({
  ids: z
    .string()
    .min(1, 'At least one document ID is required')
    .transform((raw) => [
      ...new Set(
        raw
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id.length > 0)
      )
    ])
    .pipe(
      z
        .array(documentIdField)
        .min(1, 'At least one document ID is required')
        .max(DOCUMENT_TITLES_MAX_IDS, `At most ${DOCUMENT_TITLES_MAX_IDS} document IDs are allowed`)
    )
})

// Bulk Trash purge — omit `ids` to empty the whole trash; pass ids to purge a
// selection (capped at 500). Enqueued onto the worker's `trash-purge` queue and
// drained in batches with no `take` cap on empty-all (see `lib/trashPurgeQueue.ts`).
export const trashPurgeSchema = z.object({
  ids: z.array(z.string().min(1)).max(500).optional()
})

// Bulk Trash restore — at least one id; each is owner-gated in the service.
export const trashRestoreSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500)
})

export const setDocumentFavoriteSchema = z.object({
  favorite: z.boolean()
})

export type CreateDocumentInput = z.infer<typeof createDocumentSchema>
export type UpdateDocumentMetadataInput = z.infer<typeof updateDocumentMetadataSchema>
export type DocumentQueryInput = z.infer<typeof documentQuerySchema>
export type DocumentTitlesQueryInput = z.infer<typeof documentTitlesQuerySchema>
export type TrashPurgeInput = z.infer<typeof trashPurgeSchema>
export type TrashRestoreInput = z.infer<typeof trashRestoreSchema>
export type SetDocumentFavoriteInput = z.infer<typeof setDocumentFavoriteSchema>
export type CheckSlugQueryInput = z.infer<typeof checkSlugQuerySchema>
export type RenameSlugInput = z.infer<typeof renameSlugBodySchema>
