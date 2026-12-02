import type { PrismaClient } from '../generated/prisma/client'
import { resolvePrivateAccess } from './privateAccess'

export type WsAccess = 'allow' | 'deny'

export interface WsDocumentAccessState {
  isPrivate: boolean
  readOnly: boolean
  ownerId: string | null
  deleted: boolean
  purged: boolean
}

/** Pure WS access decision — no I/O. Soft-deleted and uncertain lookups deny
 *  (fail closed); private policy is shared with REST via `resolvePrivateAccess`. */
export function resolveWsAccess(a: {
  isPrivate: boolean
  ownerId: string | null
  user: { sub?: string; is_anonymous?: boolean } | null
  lookupFailed: boolean
  /** True for a soft delete and for a purge tombstone: both must deny, so the store
   *  worker and a stale client mirror cannot resurrect the document. */
  deleted: boolean
}): WsAccess {
  if (a.lookupFailed || a.deleted) return 'deny'
  return resolvePrivateAccess({
    isPrivate: a.isPrivate,
    ownerId: a.ownerId,
    userId: a.user?.sub,
    isAnonymous: a.user?.is_anonymous
  }) === 'allow'
    ? 'allow'
    : 'deny'
}

/**
 * Single-query WS authentication lookup merging `DocumentMetadata` and `DocumentPurgeTombstone`
 * to halve connection-pool checkouts against `DB_POOL_SIZE=5`.
 */
export async function loadWsDocumentAccess(
  prisma: Pick<PrismaClient, '$queryRaw'>,
  documentId: string
): Promise<WsDocumentAccessState> {
  const rows = await prisma.$queryRaw<
    {
      isPrivate: boolean | null
      readOnly: boolean | null
      ownerId: string | null
      deletedAt: Date | null
      purged: boolean
    }[]
  >`
    SELECT
      m."isPrivate",
      m."readOnly",
      m."ownerId",
      m."deletedAt",
      EXISTS (
        SELECT 1 FROM "DocumentPurgeTombstone" t WHERE t."documentId" = ${documentId}
      ) AS purged
    FROM (SELECT 1) AS _probe
    LEFT JOIN "DocumentMetadata" m ON m."documentId" = ${documentId}
  `
  const row = rows[0]
  const purged = row?.purged === true
  return {
    isPrivate: row?.isPrivate === true,
    readOnly: row?.readOnly === true,
    ownerId: row?.ownerId ?? null,
    purged,
    deleted: row?.deletedAt != null || purged
  }
}
