import type { PrismaClient } from '../generated/prisma/client'

export type GeneralAccess = 'edit' | 'comment' | 'view' | 'invite'
export type DocumentRole = 'full' | 'edit' | 'comment' | 'view'
export type InviteLinkRole = 'edit' | 'comment' | 'view'
export type AgentAccessPolicy = 'owner_only' | 'collaborators_edit' | 'read_only' | 'disabled'
export type EffectiveRole = 'none' | DocumentRole | 'owner'
export type AllowedEffectiveRole = Exclude<EffectiveRole, 'none'>
export type DocumentAccessWant = 'read' | 'comment' | 'write' | 'manage'
export type AgentAccessNeed = 'read' | 'write'

export const MAX_DOCUMENT_GRANTS = 200

export const INVITE_LINK_ROLES: readonly InviteLinkRole[] = ['edit', 'comment', 'view']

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

/**
 * Strict owner check for lifecycle, metadata, and general-access writes.
 * Ownerless or mismatched docs never match.
 */
export function isDocumentOwner(
  existing: { ownerId?: string | null } | null | undefined,
  requesterId?: string | null
): boolean {
  return requesterId != null && existing?.ownerId != null && existing.ownerId === requesterId
}

/**
 * An ownerless document. Its title and description are open to everyone, signed in or not.
 * Its locks cannot move — there is nobody for it to be private for.
 */
export function isOpenDocument(existing: { ownerId?: string | null } | null | undefined): boolean {
  return !existing?.ownerId
}

/**
 * First-edit owner candidate: only signed-in, non-anonymous users, because
 * `resolveDocumentAccess` turns anonymous callers away from Invite-only docs.
 */
export function firstEditOwner(
  user: { sub?: string | null; email?: string | null; is_anonymous?: boolean } | null | undefined
): {
  ownerId: string | null
  email: string | null
} {
  if (!user?.sub || user.is_anonymous === true) return { ownerId: null, email: null }
  return { ownerId: user.sub, email: user.email ?? null }
}

/** True when `role` meets or exceeds `minRole` on the four-tier access ladder. */
export function hasRoleAtLeast(role: EffectiveRole, minRole: AllowedEffectiveRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole]
}

/**
 * Export gate: Owner, Full access, and Can edit can always export;
 * Can comment and Can view are blocked when `disableViewerExport` is enabled.
 */
export const canExportDocument = (args: {
  effectiveRole: AllowedEffectiveRole
  disableViewerExport?: boolean | null
}): boolean => hasRoleAtLeast(args.effectiveRole, 'edit') || !args.disableViewerExport

/**
 * Make a copy gate: Owner, Full access, and Can edit can always duplicate;
 * Can comment and Can view require a public doc with `allowVisitorCopy !== false` and `!disableViewerExport`.
 */
export const canDuplicateDocument = (args: {
  effectiveRole: AllowedEffectiveRole
  generalAccess: GeneralAccess
  allowVisitorCopy?: boolean | null
  disableViewerExport?: boolean | null
}): boolean =>
  hasRoleAtLeast(args.effectiveRole, 'edit') ||
  (args.generalAccess !== 'invite' && args.allowVisitorCopy !== false && !args.disableViewerExport)

/** True when switching general access removes link capabilities from visitors. */
export function isAccessNarrowing(prev: GeneralAccess, next: GeneralAccess): boolean {
  return GENERAL_ACCESS_RANK[next] < GENERAL_ACCESS_RANK[prev]
}

/** Invite links may only offer roles strictly above the document's general access floor. */
export function isInviteLinkRoleAboveFloor(
  role: InviteLinkRole,
  generalAccess: GeneralAccess
): boolean {
  const floor: EffectiveRole = generalAccess === 'invite' ? 'none' : generalAccess
  return ROLE_RANK[role] > ROLE_RANK[floor]
}

/** Returns invite link roles at or below `generalAccess` that must be revoked on widen. */
export function inviteLinkRolesAtOrBelowFloor(generalAccess: GeneralAccess): InviteLinkRole[] {
  return INVITE_LINK_ROLES.filter((role) => !isInviteLinkRoleAboveFloor(role, generalAccess))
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

export interface AgentDocumentAccessMeta extends DocumentAccessMeta {
  agentAccessPolicy?: AgentAccessPolicy | null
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

  if (isSignedIn && isDocumentOwner(meta, caller.userId)) {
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

  const effectiveRole: AllowedEffectiveRole =
    storedGrantRole && ROLE_RANK[storedGrantRole] > ROLE_RANK[generalAccess]
      ? storedGrantRole
      : generalAccess

  return {
    status: 'allow',
    generalAccess,
    effectiveRole,
    storedGrantRole
  }
}

/**
 * True only when `DocumentGrant` can change the outcome for `want`.
 * Pass `'full-resolution'` when the caller needs exact `storedGrantRole` / `effectiveRole`.
 */
export function needsGrantLookup(
  meta: DocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  want: DocumentAccessWant | 'full-resolution' = 'full-resolution'
): boolean {
  if (!meta || meta.deletedAt != null || meta.purged === true) return false
  if (!caller.userId || caller.isAnonymous === true) return false
  if (isDocumentOwner(meta, caller.userId)) return false

  if (want === 'full-resolution' || want === 'manage') return true
  const generalAccess = resolveGeneralAccess(meta)
  if (want === 'read') return generalAccess === 'invite'
  if (want === 'comment') return generalAccess === 'invite' || generalAccess === 'view'
  return generalAccess !== 'edit'
}

/**
 * True when a Connected app request needs a `DocumentGrant` query.
 * Always true for non-owners on Invite-only docs so private docs never leak existence.
 */
export function needsAgentGrantLookup(
  meta: AgentDocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  need: AgentAccessNeed
): boolean {
  if (!meta || meta.deletedAt != null || meta.purged === true) return false
  if (!caller.userId || caller.isAnonymous === true) return false
  if (isDocumentOwner(meta, caller.userId)) return false

  const generalAccess = resolveGeneralAccess(meta)
  if (generalAccess === 'invite') return true
  if (need === 'read') return false

  const policy: AgentAccessPolicy = meta.agentAccessPolicy ?? 'owner_only'
  return policy === 'collaborators_edit' && !isOpenDocument(meta)
}

export type AgentAccessResolution =
  | {
      status: 'allow'
      generalAccess: GeneralAccess
      effectiveRole: AllowedEffectiveRole
      storedGrantRole: DocumentRole | null
    }
  | { status: 'not-found' }
  | { status: 'unavailable' }
  | { status: 'ai-disabled' }
  | { status: 'ai-read-only' }
  | { status: 'open-document' }
  | { status: 'owner-only' }
  | { status: 'collaborator-edit-required' }

/**
 * Pure Agent access resolver for `/api/mcp`.
 * Checks base access before `agentAccessPolicy` so private docs never leak existence.
 */
export function resolveAgentDocumentAccess(
  meta: AgentDocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  need: AgentAccessNeed,
  grant: DocumentGrantRecord | null = null,
  options: { now?: Date; grantLookupFailed?: boolean } = {}
): AgentAccessResolution {
  const base = resolveDocumentAccess(meta, caller, grant, options)
  if (base.status === 'unavailable') return { status: 'unavailable' }
  if (base.status !== 'allow') return { status: 'not-found' }

  const policy: AgentAccessPolicy = meta?.agentAccessPolicy ?? 'owner_only'
  if (policy === 'disabled') return { status: 'ai-disabled' }

  if (need === 'write') {
    if (policy === 'read_only') return { status: 'ai-read-only' }
    if (isOpenDocument(meta)) return { status: 'open-document' }
    if (policy === 'owner_only') {
      if (base.effectiveRole !== 'owner') return { status: 'owner-only' }
    } else if (policy === 'collaborators_edit') {
      const canCollaboratorEdit =
        base.effectiveRole === 'owner' ||
        (base.storedGrantRole !== null && hasRoleAtLeast(base.storedGrantRole, 'edit'))
      if (!canCollaboratorEdit) return { status: 'collaborator-edit-required' }
    }
  }

  return {
    status: 'allow',
    generalAccess: base.generalAccess,
    effectiveRole: base.effectiveRole,
    storedGrantRole: base.storedGrantRole
  }
}

export type CallerGrantLookup =
  { ok: true; grant: DocumentGrantRecord | null } | { ok: false; error?: unknown }

/**
 * Loads one signed-in non-owner's grant row by primary key.
 * Returns `{ ok: false, error }` on query errors so callers fail closed and log cleanly.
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
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * Skips `DocumentGrant` when the access floor or ownership settles access.
 * Otherwise loads the grant and fails closed on DB errors.
 */
export async function resolveCallerDocumentAccess(
  prisma: Pick<PrismaClient, 'documentGrant'>,
  documentId: string,
  meta: DocumentAccessMeta | null | undefined,
  caller: DocumentAccessCaller,
  options: { want?: DocumentAccessWant | 'full-resolution'; now?: Date } = {}
): Promise<DocumentAccessResolution> {
  const want = options.want ?? 'full-resolution'
  const grantLookup = needsGrantLookup(meta, caller, want)
    ? await loadCallerDocumentGrant(prisma, documentId, caller, meta?.ownerId ?? null)
    : { ok: true as const, grant: null }

  return resolveDocumentAccess(meta, caller, grantLookup.ok ? grantLookup.grant : null, {
    now: options.now,
    grantLookupFailed: !grantLookup.ok
  })
}

export interface ManagedDocumentMeta {
  documentId: string
  slug: string
  title: string | null
  ownerId: string | null
  generalAccess: GeneralAccess
  isPrivate: boolean
  readOnly: boolean
  deletedAt: Date | null
}

export type DocumentManagerGate =
  | {
      status: 'ok'
      doc: ManagedDocumentMeta
      resolution: Extract<DocumentAccessResolution, { status: 'allow' }>
    }
  | { status: 'not-found' }
  | { status: 'open-document' }
  | { status: 'unavailable' }
  | { status: 'forbidden' }

/**
 * Loads document metadata and verifies the requester is Owner or `Full access` manager.
 * Works on both `PrismaClient` and `Prisma.TransactionClient`.
 */
export async function requireDocumentManager(
  db: Pick<PrismaClient, 'documentMetadata' | 'documentGrant'>,
  documentId: string,
  requesterId: string,
  now: Date = new Date()
): Promise<DocumentManagerGate> {
  const doc = await db.documentMetadata.findUnique({
    where: { documentId },
    select: {
      documentId: true,
      slug: true,
      title: true,
      ownerId: true,
      generalAccess: true,
      isPrivate: true,
      readOnly: true,
      deletedAt: true
    }
  })
  if (!doc || doc.deletedAt) return { status: 'not-found' }
  if (isOpenDocument(doc)) return { status: 'open-document' }

  const resolution = await resolveCallerDocumentAccess(
    db,
    doc.documentId,
    doc,
    { userId: requesterId },
    { want: 'manage', now }
  )
  if (resolution.status === 'unavailable') return { status: 'unavailable' }
  if (resolution.status !== 'allow' || !hasRoleAtLeast(resolution.effectiveRole, 'full')) {
    return { status: 'forbidden' }
  }
  return { status: 'ok', doc, resolution }
}

export interface KeepGrantEntry {
  userId: string
  role: DocumentRole
}

export interface ExistingActiveGrant {
  userId: string
  role: DocumentRole
  expiresAt: Date | null
}

export interface PlannedKeepGrantEntry extends KeepGrantEntry {
  expiresAt: Date | null
}

export type InviteOnlyPlan =
  | { ok: false; reason: 'grant-limit-exceeded' }
  | {
      ok: true
      merged: PlannedKeepGrantEntry[]
      upserts: PlannedKeepGrantEntry[]
      keptUserIds: string[]
      changedUserIds: string[]
    }

/**
 * Resolves the `expiresAt` to persist when upserting a grant:
 * - explicit `Date` or `null` wins,
 * - `undefined` preserves an *active* grant's existing expiry, and clears stale expiry on
 *   missing, revoked, or already-expired grants so re-granting never resurrects a dead timestamp.
 */
export const resolvePreservedGrantExpiry = (
  existingGrant: Pick<DocumentGrantRecord, 'role' | 'expiresAt' | 'revokedAt'> | null | undefined,
  requestedExpiresAt: Date | null | undefined,
  now: Date = new Date()
): Date | null => {
  if (requestedExpiresAt !== undefined) return requestedExpiresAt
  return activeGrantRole(existingGrant ?? null, now) !== null
    ? (existingGrant?.expiresAt ?? null)
    : null
}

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
 * Preserves active timed grants' `expiresAt`, enforces the 200-grant cap when adding grants,
 * and identifies kept users whose effective role changed.
 */
export function planInviteOnlyGrants(args: {
  existingActiveGrants: readonly ExistingActiveGrant[]
  keep: readonly KeepGrantEntry[]
  ownerId: string | null
  prevGeneralAccess: GeneralAccess
  now: Date
}): InviteOnlyPlan {
  const normalizedKeep = normalizeKeepList(args.keep, args.ownerId)
  const existingByUser = new Map<string, ExistingActiveGrant>()
  for (const grant of args.existingActiveGrants) {
    if (args.ownerId && grant.userId === args.ownerId) continue
    existingByUser.set(grant.userId, grant)
  }

  const upserts: PlannedKeepGrantEntry[] = normalizedKeep.map((entry) => {
    const prev = existingByUser.get(entry.userId)
    const preservedExpiry =
      prev && (prev.expiresAt === null || prev.expiresAt.getTime() > args.now.getTime())
        ? prev.expiresAt
        : null
    return { userId: entry.userId, role: entry.role, expiresAt: preservedExpiry }
  })

  const mergedByUser = new Map<string, PlannedKeepGrantEntry>()
  for (const [userId, grant] of existingByUser) {
    mergedByUser.set(userId, { userId, role: grant.role, expiresAt: grant.expiresAt })
  }
  for (const entry of upserts) {
    mergedByUser.set(entry.userId, entry)
  }

  if (upserts.length > 0 && mergedByUser.size > MAX_DOCUMENT_GRANTS) {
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

export type OwnershipTransferActionMode = 'preview' | 'accept' | 'decline'

export type OwnershipTransferValidationError =
  | 'not-found'
  | 'document-unavailable'
  | 'already-accepted'
  | 'already-declined'
  | 'already-cancelled'
  | 'expired'
  | 'owner-changed'
  | 'caller-is-owner'
  | 'email-mismatch'

export interface OwnershipTransferCandidate {
  documentId: string
  fromOwnerId: string
  toEmail: string
  acceptedAt: Date | null
  declinedAt: Date | null
  cancelledAt: Date | null
  expiresAt: Date
}

export interface OwnershipTransferDocState {
  ownerId: string | null
  deletedAt: Date | null
}

/**
 * Canonical ownership-transfer validity state machine shared by preview, accept,
 * decline, and the in-memory test harness.
 *
 * Precedence checks trashed/purged documents before terminal transfer states so
 * soft-deleted documents (which also stamp `cancelledAt`) return HTTP 410
 * (`document-unavailable`) on accept/decline, then checks terminal states, owner
 * invariants, and exact verified email match for accept/decline.
 */
export const evaluateOwnershipTransferAction = <
  TTransfer extends OwnershipTransferCandidate,
  TDoc extends OwnershipTransferDocState
>(args: {
  transfer: TTransfer | null
  documentId?: string
  doc: TDoc | null | undefined
  docPurged?: boolean
  callerId?: string | null
  callerEmail?: string | null
  mode: OwnershipTransferActionMode
  now?: Date
}):
  | { ok: true; transfer: TTransfer; doc: TDoc }
  | { ok: false; reason: OwnershipTransferValidationError } => {
  const { transfer, doc, docPurged, callerId, callerEmail, mode } = args
  const now = args.now ?? new Date()

  if (!transfer || (args.documentId !== undefined && transfer.documentId !== args.documentId)) {
    return { ok: false, reason: 'not-found' }
  }
  if (!doc || doc.deletedAt !== null || docPurged) {
    return { ok: false, reason: 'document-unavailable' }
  }
  if (transfer.acceptedAt !== null) return { ok: false, reason: 'already-accepted' }
  if (transfer.declinedAt !== null) return { ok: false, reason: 'already-declined' }
  if (transfer.cancelledAt !== null) return { ok: false, reason: 'already-cancelled' }
  if (transfer.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' }
  if (!doc.ownerId || doc.ownerId !== transfer.fromOwnerId) {
    return { ok: false, reason: 'owner-changed' }
  }

  if (mode === 'preview') return { ok: true, transfer, doc }

  if (callerId && callerId === transfer.fromOwnerId) {
    return { ok: false, reason: 'caller-is-owner' }
  }
  const normalizedCallerEmail = callerEmail?.trim().toLowerCase() ?? ''
  if (!normalizedCallerEmail || normalizedCallerEmail !== transfer.toEmail.trim().toLowerCase()) {
    return { ok: false, reason: 'email-mismatch' }
  }
  return { ok: true, transfer, doc }
}

/** Maps a failed `evaluateOwnershipTransferAction` verdict onto accept/decline store status. */
export const toTransferMutationFailure = (
  reason: OwnershipTransferValidationError
):
  | { status: 'document-unavailable' }
  | { status: 'email-mismatch-forbidden' }
  | { status: 'invalid' } => {
  if (reason === 'document-unavailable') return { status: 'document-unavailable' }
  if (reason === 'email-mismatch') return { status: 'email-mismatch-forbidden' }
  return { status: 'invalid' }
}
