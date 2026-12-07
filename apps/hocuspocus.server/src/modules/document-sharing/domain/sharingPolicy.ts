import { type EffectiveRole, hasRoleAtLeast } from '../../../lib/documentAccess'

/** Emails appear only to Owner and Full access callers. */
export const canSeeGrantEmails = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Visitors remain strictly Owner-only so non-owners never enumerate passive readers. */
export const canSeeVisitors = (role: EffectiveRole): boolean => role === 'owner'

/** Owner and Full access can add, change, or remove collaborator grants. */
export const canManageGrants = (role: EffectiveRole): boolean => hasRoleAtLeast(role, 'full')

/** Older invite links cannot re-admit a collaborator removed after the link was minted. */
export const isInviteLinkUsableAfterRevoke = (
  linkCreatedAt: Date,
  grantRevokedAt: Date | null | undefined
): boolean => grantRevokedAt == null || linkCreatedAt.getTime() > grantRevokedAt.getTime()
