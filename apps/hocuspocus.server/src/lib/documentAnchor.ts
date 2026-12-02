import type { Prisma, PrismaClient } from '../generated/prisma/client'

const DEFAULT_ANCHOR_SELECT = {
  id: true,
  version: true,
  createdAt: true
} as const satisfies Prisma.DocumentsSelect

export interface DocumentAnchorResult<TRow> {
  anchor: TRow | null
  /** True only when `fallbackToOldest: true` stood in with the oldest surviving row. */
  baselinePruned: boolean
}

export interface ResolveDocumentAnchorOptions<TSelect extends Prisma.DocumentsSelect> {
  /**
   * When `false` (default), a `since` predating every surviving row returns `anchor: null`
   * (preserving `GET /api/documents/:id/changes` contract per `CLAUDE.md`).
   * When `true`, falls back to the oldest surviving row (`history.list` and `history.section`).
   */
  fallbackToOldest?: boolean
  select?: TSelect
}

export type AnchorPrismaClient = Pick<PrismaClient, 'documents'>

export async function resolveDocumentAnchor<
  TSelect extends Prisma.DocumentsSelect = typeof DEFAULT_ANCHOR_SELECT
>(
  prisma: AnchorPrismaClient,
  documentId: string,
  since: Date,
  opts?: ResolveDocumentAnchorOptions<TSelect>
): Promise<DocumentAnchorResult<Prisma.DocumentsGetPayload<{ select: TSelect }>>> {
  if (!Number.isFinite(since.getTime())) {
    return { anchor: null, baselinePruned: false }
  }

  const select = (opts?.select ?? DEFAULT_ANCHOR_SELECT) as TSelect

  // Served by "Documents_documentId_createdAt_version_idx" (documentId, createdAt DESC, version DESC).
  // The `version` tiebreak is load-bearing: a P2002-healed retry can mint two rows inside one second.
  const exact = await prisma.documents.findFirst({
    where: { documentId, createdAt: { lte: since } },
    orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
    select
  })
  if (exact) return { anchor: exact, baselinePruned: false }

  if (!opts?.fallbackToOldest) {
    return { anchor: null, baselinePruned: false }
  }

  const oldest = await prisma.documents.findFirst({
    where: { documentId },
    orderBy: [{ createdAt: 'asc' }, { version: 'asc' }],
    select
  })
  return { anchor: oldest ?? null, baselinePruned: oldest !== null }
}
