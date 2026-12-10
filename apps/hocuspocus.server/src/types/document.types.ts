export interface CreateDocumentParams {
  slug: string
  title: string
  description?: string
  keywords?: string[]
  userId?: string
  email?: string
}

export interface UpdateDocumentParams {
  title?: string
  description?: string
  keywords?: string[]
  readOnly?: boolean
  isPrivate?: boolean
  // URL slug — anchors a draft's row under the slug reload resolves by; create-only.
  slug?: string
}

// Allowlisted list sort keys — mapped to a fixed Prisma orderBy in the service.
export type DocumentSortKey =
  'updatedAt_desc' | 'createdAt_desc' | 'lastOpenedAt_desc' | 'title_asc' | 'title_desc'

export interface SearchDocumentsParams {
  title?: string
  keywords?: string
  description?: string
  ownerId?: string
  // Verified caller (token.sub); absence or a missing ownerId clamps private rows out.
  requesterId?: string
  // Trash view: return the owner's soft-deleted docs (deletedAt set) instead of live ones.
  deleted?: boolean
  // The `all` / `shared` / `joined` list scope. `documentIds` is the caller's active membership set,
  // read on the server from token.sub, never from the client. Needs `requesterId`.
  membership?: { scope: 'all' | 'shared' | 'joined'; documentIds: string[] }
  sort?: DocumentSortKey
  limit: number
  offset: number
}

/** `Documents.version` is int4; anything past this is invalid rather than a Prisma throw. */
export const MAX_VERSION_NUMBER = 2_147_483_647

/** Validates a positive int4 `Documents.version` value (`1..MAX_VERSION_NUMBER`). */
export const toValidVersion = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_VERSION_NUMBER
    ? value
    : undefined

/** Every id an attribution row can name: the trigger, plus every contributor. */
export const distinctUserIds = (
  rows: readonly { triggeredBy: string | null; contributors: readonly string[] }[]
): string[] => {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.triggeredBy) ids.add(row.triggeredBy)
    for (const contributor of row.contributors) if (contributor) ids.add(contributor)
  }
  return [...ids]
}

export interface HistoryPayload {
  type: string
  documentId: string
  version?: number
  /** Older-page cursor. Absent on the first page. */
  beforeVersion?: number
  /** ISO instant. The first page also returns the Anchor for this instant in `anchor`. */
  since?: string
  msg?: string
}
