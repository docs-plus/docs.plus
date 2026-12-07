import {
  type AllowedEffectiveRole,
  type DocumentRole,
  type EffectiveRole,
  type GeneralAccess,
  hasRoleAtLeast,
  resolveDocumentAccess,
  ROLE_RANK
} from '../../../lib/documentAccess'
import { type InviteLinkRole, type KeepGrantEntry, MAX_DOCUMENT_GRANTS } from '../types'

/** Emails appear only to Owner and Full access callers. */
export const canSeeGrantEmails = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Visitors remain strictly Owner-only so non-owners never enumerate passive readers. */
export const canSeeVisitors = (role: EffectiveRole): boolean => role === 'owner'

/** Owner and Full access can add, change, or remove collaborator grants. */
export const canManageGrants = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Only the document owner may widen or change General access. */
export const canChangeGeneralAccess = (role: EffectiveRole): boolean => role === 'owner'

/** Only the document owner may change document settings such as AI access policy. */
export const canChangeDocumentSettings = (role: EffectiveRole): boolean => role === 'owner'

/** Invite links may only offer roles strictly above the document's general access floor. */
export const isInviteLinkRoleAboveFloor = (
  role: InviteLinkRole,
  generalAccess: GeneralAccess
): boolean => {
  const floor: EffectiveRole = generalAccess === 'invite' ? 'none' : generalAccess
  return ROLE_RANK[role] > ROLE_RANK[floor]
}

/** Older invite links cannot re-admit a collaborator removed after the link was minted. */
export const isInviteLinkUsableAfterRevoke = (
  linkCreatedAt: Date,
  grantRevokedAt: Date | null | undefined
): boolean => grantRevokedAt == null || linkCreatedAt.getTime() > grantRevokedAt.getTime()

/** Deduplicates keep entries (last role wins) and strips the document owner. */
export function normalizeKeepList(
  keep: readonly KeepGrantEntry[],
  ownerId: string | null
): KeepGrantEntry[] {
  const byUser = new Map<string, DocumentRole>()
  for (const entry of keep) {
    if (ownerId && entry.userId === ownerId) continue
    byUser.set(entry.userId, entry.role)
  }
  return [...byUser.entries()].map(([userId, role]) => ({ userId, role }))
}

export interface ExistingActiveGrant {
  userId: string
  role: DocumentRole
  expiresAt: Date | null
}

export type InviteOnlyPlan =
  | { ok: false; reason: 'grant-limit-exceeded' }
  | {
      ok: true
      merged: Array<{ userId: string; role: DocumentRole; expiresAt: Date | null }>
      upserts: KeepGrantEntry[]
      keptUserIds: string[]
      changedUserIds: string[]
    }

const effectiveRoleFor = (
  generalAccess: GeneralAccess,
  ownerId: string | null,
  userId: string,
  grant: { role: DocumentRole; expiresAt: Date | null } | null,
  now: Date
): AllowedEffectiveRole | null => {
  const res = resolveDocumentAccess(
    {
      generalAccess,
      isPrivate: generalAccess === 'invite',
      readOnly: generalAccess === 'comment' || generalAccess === 'view',
      ownerId,
      deletedAt: null
    },
    { userId },
    grant ? { role: grant.role, revokedAt: null, expiresAt: grant.expiresAt } : null,
    { now }
  )
  return res.status === 'allow' ? res.effectiveRole : null
}

/**
 * Merges preserved active grants with the chosen keep-list for `Public -> Invite only`.
 * Enforces the 200-grant cap and identifies kept users whose effective role changed.
 */
export function planInviteOnlyGrants(args: {
  existingActiveGrants: readonly ExistingActiveGrant[]
  keep: readonly KeepGrantEntry[]
  ownerId: string | null
  prevGeneralAccess: GeneralAccess
  now: Date
}): InviteOnlyPlan {
  const upserts = normalizeKeepList(args.keep, args.ownerId)
  const existingByUser = new Map<string, ExistingActiveGrant>()
  for (const grant of args.existingActiveGrants) {
    if (args.ownerId && grant.userId === args.ownerId) continue
    existingByUser.set(grant.userId, grant)
  }

  const mergedByUser = new Map<
    string,
    { userId: string; role: DocumentRole; expiresAt: Date | null }
  >()
  for (const [userId, grant] of existingByUser) {
    mergedByUser.set(userId, { userId, role: grant.role, expiresAt: grant.expiresAt })
  }
  for (const entry of upserts) {
    mergedByUser.set(entry.userId, { userId: entry.userId, role: entry.role, expiresAt: null })
  }

  if (mergedByUser.size > MAX_DOCUMENT_GRANTS) {
    return { ok: false, reason: 'grant-limit-exceeded' }
  }

  const merged = [...mergedByUser.values()]
  const keptUserIds = merged.map((entry) => entry.userId)
  const changedUserIds: string[] = []

  for (const entry of merged) {
    const prevGrant = existingByUser.get(entry.userId) ?? null
    const prevRole = effectiveRoleFor(
      args.prevGeneralAccess,
      args.ownerId,
      entry.userId,
      prevGrant,
      args.now
    )
    const nextRole = effectiveRoleFor('invite', args.ownerId, entry.userId, entry, args.now)
    if (prevRole !== nextRole) changedUserIds.push(entry.userId)
  }

  return { ok: true, merged, upserts, keptUserIds, changedUserIds }
}
