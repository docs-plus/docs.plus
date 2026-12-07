import type { StoreDocumentContext } from '../types'

/** Strict owner check for lifecycle, metadata, and general-access writes. Distinct from
 *  resolveDocumentAccess, which admits grantees and public readers; ownerless or mismatched
 *  docs never match. */
export function isDocumentOwner(
  existing: { ownerId?: string | null } | null | undefined,
  requesterId?: string | null
): boolean {
  return requesterId != null && existing?.ownerId != null && existing.ownerId === requesterId
}

/** An ownerless document. Its title and description are open to everyone, signed
 *  in or not. Its locks cannot move — there is nobody for it to be private for. */
export function isOpenDocument(existing: { ownerId?: string | null } | null | undefined): boolean {
  return !existing?.ownerId
}

/** First-edit owner candidate: only signed-in, non-anonymous users, because
 *  resolveDocumentAccess turns anonymous callers away from Invite-only docs. */
export function firstEditOwner(user: StoreDocumentContext['user'] | null): {
  ownerId: string | null
  email: string | null
} {
  if (!user?.sub || user.is_anonymous === true) return { ownerId: null, email: null }
  return { ownerId: user.sub, email: user.email ?? null }
}
