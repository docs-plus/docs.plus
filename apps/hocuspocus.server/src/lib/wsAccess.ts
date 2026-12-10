import type { PrismaClient } from '../generated/prisma/client'
import {
  type DocumentGrantRecord,
  type DocumentRole,
  type EffectiveRole,
  type GeneralAccess,
  hasRoleAtLeast,
  resolveDocumentAccess,
  resolveGeneralAccess
} from './documentAccess'

export type WsAccess = 'allow' | 'deny'
export type WsAccessDenyReason = 'lookup-failed' | 'purged' | 'deleted' | 'private'

export interface WsDocumentAccessState {
  generalAccess: GeneralAccess
  isPrivate: boolean
  readOnly: boolean
  ownerId: string | null
  deleted: boolean
  purged: boolean
  grant: DocumentGrantRecord | null
}

export type WsAccessDecision =
  | {
      access: 'allow'
      effectiveRole: EffectiveRole
      storedGrantRole: DocumentRole | null
      readOnly: boolean
    }
  | {
      access: 'deny'
      reason: WsAccessDenyReason
      effectiveRole: 'none'
      storedGrantRole: null
      readOnly: true
    }

const denyDecision = (reason: WsAccessDenyReason): WsAccessDecision => ({
  access: 'deny',
  reason,
  effectiveRole: 'none',
  storedGrantRole: null,
  readOnly: true
})

/** Pure WS access and read-only verdict backed by `resolveDocumentAccess`. */
export function resolveWsDocumentAccess(a: {
  generalAccess?: GeneralAccess | null
  isPrivate: boolean
  readOnly?: boolean
  ownerId: string | null
  user: { sub?: string; is_anonymous?: boolean } | null
  grant?: DocumentGrantRecord | null
  lookupFailed: boolean
  /** True for a soft delete or purge tombstone so stale mirrors cannot resurrect the doc. */
  deleted: boolean
  /** True when a purge tombstone exists (takes precedence over `deleted` for deny reason). */
  purged?: boolean
  now?: Date
}): WsAccessDecision {
  if (a.lookupFailed) return denyDecision('lookup-failed')
  if (a.purged) return denyDecision('purged')
  if (a.deleted) return denyDecision('deleted')

  const res = resolveDocumentAccess(
    {
      generalAccess: a.generalAccess,
      isPrivate: a.isPrivate,
      readOnly: a.readOnly ?? false,
      ownerId: a.ownerId,
      deletedAt: null
    },
    { userId: a.user?.sub, isAnonymous: a.user?.is_anonymous },
    a.grant ?? null,
    { now: a.now }
  )

  if (res.status !== 'allow') return denyDecision('private')

  return {
    access: 'allow',
    effectiveRole: res.effectiveRole,
    storedGrantRole: res.storedGrantRole,
    readOnly: !hasRoleAtLeast(res.effectiveRole, 'edit')
  }
}

/**
 * Single-query WS auth lookup joining `DocumentMetadata`, `DocumentPurgeTombstone`,
 * and `DocumentGrant` to protect `DB_POOL_SIZE=5` from extra round trips.
 */
export async function loadWsDocumentAccess(
  prisma: Pick<PrismaClient, '$queryRaw'>,
  documentId: string,
  userId?: string | null
): Promise<WsDocumentAccessState> {
  const grantUserId = userId ?? null
  const rows = await prisma.$queryRaw<
    {
      generalAccess: GeneralAccess | null
      isPrivate: boolean | null
      readOnly: boolean | null
      ownerId: string | null
      deletedAt: Date | null
      purged: boolean
      grantRole: DocumentRole | null
      grantRevokedAt: Date | null
      grantExpiresAt: Date | null
    }[]
  >`
    SELECT
      m."generalAccess",
      m."isPrivate",
      m."readOnly",
      m."ownerId",
      m."deletedAt",
      EXISTS (
        SELECT 1 FROM "DocumentPurgeTombstone" t WHERE t."documentId" = ${documentId}
      ) AS purged,
      g."role" AS "grantRole",
      g."revokedAt" AS "grantRevokedAt",
      g."expiresAt" AS "grantExpiresAt"
    FROM (SELECT 1) AS _probe
    LEFT JOIN "DocumentMetadata" m ON m."documentId" = ${documentId}
    LEFT JOIN "DocumentGrant" g
      ON g."documentId" = ${documentId}
      AND ${grantUserId}::text IS NOT NULL
      AND g."userId" = ${grantUserId}::text
  `
  const row = rows[0]
  const purged = row?.purged === true
  const isPrivate = row?.isPrivate === true
  const readOnly = row?.readOnly === true
  const generalAccess = resolveGeneralAccess({
    generalAccess: row?.generalAccess ?? null,
    isPrivate,
    readOnly
  })
  const grant: DocumentGrantRecord | null = row?.grantRole
    ? {
        role: row.grantRole,
        revokedAt: row.grantRevokedAt ?? null,
        expiresAt: row.grantExpiresAt ?? null
      }
    : null

  return {
    generalAccess,
    isPrivate,
    readOnly,
    ownerId: row?.ownerId ?? null,
    purged,
    deleted: row?.deletedAt != null || purged,
    grant
  }
}
