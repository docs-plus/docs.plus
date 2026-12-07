import type { PrismaClient } from '../generated/prisma/client'

export type GeneralAccess = 'edit' | 'comment' | 'view' | 'invite'
export type DocumentRole = 'full' | 'edit' | 'comment' | 'view'
export type AgentAccessPolicy = 'owner_only' | 'collaborators_edit' | 'read_only' | 'disabled'
export type EffectiveRole = 'none' | DocumentRole | 'owner'
export type AllowedEffectiveRole = Exclude<EffectiveRole, 'none'>

export const ROLE_RANK: Readonly<Record<EffectiveRole, number>> = {
  none: 0,
  view: 1,
  comment: 2,
  edit: 3,
  full: 4,
  owner: 5
}

const GENERAL_ACCESS_RANK: Readonly<Record<GeneralAccess, number>> = {
  invite: 0,
  view: 1,
  comment: 2,
  edit: 3
}

/** True when `role` meets or exceeds `minRole` on the four-tier access ladder. */
export function hasRoleAtLeast(role: EffectiveRole, minRole: AllowedEffectiveRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole]
}

/** True when switching general access removes link capabilities from visitors. */
export function isAccessNarrowing(prev: GeneralAccess, next: GeneralAccess): boolean {
  return GENERAL_ACCESS_RANK[next] < GENERAL_ACCESS_RANK[prev]
}

/** Maps canonical general access onto the legacy `isPrivate` and `readOnly` columns. */
export function generalAccessToLegacyFlags(generalAccess: GeneralAccess): {
  isPrivate: boolean
  readOnly: boolean
} {
  switch (generalAccess) {
    case 'edit':
      return { isPrivate: false, readOnly: false }
    case 'comment':
    case 'view':
      return { isPrivate: false, readOnly: true }
    case 'invite':
      return { isPrivate: true, readOnly: false }
  }
}

/** Reads `generalAccess`, falling back to legacy booleans for unmigrated fixtures. */
export function resolveGeneralAccess(meta: {
  generalAccess?: GeneralAccess | null
  isPrivate?: boolean | null
  readOnly?: boolean | null
}): GeneralAccess {
  if (meta.generalAccess) return meta.generalAccess
  if (meta.isPrivate) return 'invite'
  if (meta.readOnly) return 'comment'
  return 'edit'
}

/** Computes lockstep access columns when a legacy writer flips `isPrivate` or `readOnly`. */
export function resolveNextAccessFromLegacyFlags(args: {
  existing?: {
    generalAccess?: GeneralAccess | null
    isPrivate: boolean
    readOnly: boolean
  } | null
  isPrivate?: boolean
  readOnly?: boolean
}): { generalAccess: GeneralAccess; isPrivate: boolean; readOnly: boolean } {
  const prevGeneralAccess = args.existing ? resolveGeneralAccess(args.existing) : 'edit'
  const nextPrivate = args.isPrivate ?? args.existing?.isPrivate ?? false
  if (nextPrivate) {
    return { generalAccess: 'invite', isPrivate: true, readOnly: false }
  }
  const nextReadOnly =
    args.readOnly ?? (args.isPrivate === false ? false : (args.existing?.readOnly ?? false))
  if (nextReadOnly) {
    const generalAccess: GeneralAccess = prevGeneralAccess === 'view' ? 'view' : 'comment'
    return { generalAccess, isPrivate: false, readOnly: true }
  }
  return { generalAccess: 'edit', isPrivate: false, readOnly: false }
}

export interface DocumentGrantRecord {
  role: DocumentRole
  revokedAt?: Date | null
  expiresAt?: Date | null
}

/** Returns the grant role when active, or `null` when absent, revoked, or expired. */
export function activeGrantRole(
  grant: DocumentGrantRecord | null | undefined,
  now: Date = new Date()
): DocumentRole | null {
  if (!grant) return null
  if (grant.revokedAt != null) return null
  if (grant.expiresAt != null && grant.expiresAt.getTime() <= now.getTime()) return null
  return grant.role
}

export interface DocumentAccessMeta {
  generalAccess?: GeneralAccess | null
  isPrivate: boolean
  readOnly: boolean
  ownerId: string | null
  deletedAt: Date | null
  purged?: boolean
}

export interface DocumentAccessCaller {
  userId?: string | null
  isAnonymous?: boolean
}

export type DocumentAccessResolution =
  | { status: 'not-found' }
  | { status: 'sign-in-required'; generalAccess: GeneralAccess }
  | { status: 'denied'; generalAccess: GeneralAccess }
  | { status: 'unavailable' }
  | {
      status: 'allow'
      generalAccess: GeneralAccess
      effectiveRole: AllowedEffectiveRole
      storedGrantRole: DocumentRole | null
    }

/**
 * Pure orthogonal access resolver: `effectiveRole = max(generalFloor, personalRole)`.
 * Fails closed on deleted rows, purged tombstones, or grant lookup errors.
 */
export function resolveDocumentAccess(
  meta: DocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  grant: DocumentGrantRecord | null = null,
  options: { now?: Date; grantLookupFailed?: boolean } = {}
): DocumentAccessResolution {
  if (!meta || meta.deletedAt != null || meta.purged === true) {
    return { status: 'not-found' }
  }
  if (options.grantLookupFailed === true) {
    return { status: 'unavailable' }
  }

  const generalAccess = resolveGeneralAccess(meta)
  const isSignedIn = Boolean(caller.userId) && caller.isAnonymous !== true

  if (isSignedIn && meta.ownerId != null && caller.userId === meta.ownerId) {
    return {
      status: 'allow',
      generalAccess,
      effectiveRole: 'owner',
      storedGrantRole: null
    }
  }

  const storedGrantRole = isSignedIn ? activeGrantRole(grant, options.now) : null

  if (generalAccess === 'invite') {
    if (!isSignedIn) return { status: 'sign-in-required', generalAccess }
    if (storedGrantRole !== null) {
      return {
        status: 'allow',
        generalAccess,
        effectiveRole: storedGrantRole,
        storedGrantRole
      }
    }
    // Keep the sign-in wall when an unmigrated Invite only row has no owner.
    if (!meta.ownerId) return { status: 'sign-in-required', generalAccess }
    return { status: 'denied', generalAccess }
  }

  const personalRole: EffectiveRole = storedGrantRole ?? 'none'
  const effectiveRole: AllowedEffectiveRole =
    ROLE_RANK[personalRole] > ROLE_RANK[generalAccess]
      ? (personalRole as AllowedEffectiveRole)
      : generalAccess

  return {
    status: 'allow',
    generalAccess,
    effectiveRole,
    storedGrantRole
  }
}

export type DocumentAccess =
  'allow' | 'not-found' | 'sign-in-required' | 'denied' | 'read-only' | 'unavailable'

/**
 * Maps orthogonal access onto one action verdict per surface.
 * Service role is checked by the caller before asking.
 */
export function decideDocumentAccess(
  meta: DocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  want: 'read' | 'comment' | 'write' | 'manage',
  grant: DocumentGrantRecord | null = null,
  options: { now?: Date; grantLookupFailed?: boolean } = {}
): DocumentAccess {
  const resolution = resolveDocumentAccess(meta, caller, grant, options)
  if (resolution.status !== 'allow') return resolution.status

  if (want === 'write' && !hasRoleAtLeast(resolution.effectiveRole, 'edit')) return 'read-only'
  if (want === 'comment' && !hasRoleAtLeast(resolution.effectiveRole, 'comment')) return 'read-only'
  if (want === 'manage' && !hasRoleAtLeast(resolution.effectiveRole, 'full')) return 'denied'
  return 'allow'
}

export type CallerGrantLookup = { ok: true; grant: DocumentGrantRecord | null } | { ok: false }

/**
 * Loads one signed-in non-owner's grant row by primary key.
 * Returns `{ ok: false }` on query errors so callers fail closed.
 */
export async function loadCallerDocumentGrant(
  prisma: Pick<PrismaClient, 'documentGrant'>,
  documentId: string,
  caller: DocumentAccessCaller,
  ownerId: string | null
): Promise<CallerGrantLookup> {
  if (!caller.userId || caller.isAnonymous === true) return { ok: true, grant: null }
  if (ownerId != null && caller.userId === ownerId) return { ok: true, grant: null }

  try {
    const grant = await prisma.documentGrant.findUnique({
      where: { documentId_userId: { documentId, userId: caller.userId } },
      select: { role: true, revokedAt: true, expiresAt: true }
    })
    return { ok: true, grant }
  } catch {
    return { ok: false }
  }
}
