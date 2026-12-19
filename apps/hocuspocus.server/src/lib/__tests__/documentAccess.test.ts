import { describe, expect, test } from 'bun:test'

import {
  type DocumentRole,
  evaluateOwnershipTransferAction,
  firstEditOwner,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  inviteLinkRolesAtOrBelowFloor,
  isAccessNarrowing,
  isDocumentOwner,
  isInviteLinkRoleAboveFloor,
  isOpenDocument,
  needsAgentGrantLookup,
  needsGrantLookup,
  planInviteOnlyGrants,
  resolveAgentDocumentAccess,
  resolveCallerDocumentAccess,
  resolveDocumentAccess,
  resolveNextAccessFromLegacyFlags,
  resolvePreservedGrantExpiry,
  toTransferMutationFailure
} from '../documentAccess'
import {
  buildContentChangeRpcParams,
  openableSlug,
  type PadLinkRow,
  resolveContentChangeAudience
} from '../padLink'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-12-07T12:00:00.000Z')
const PAST = new Date('2026-12-07T11:59:59.000Z')
const FUTURE = new Date('2026-12-07T12:05:00.000Z')

const makeMeta = (
  generalAccess: GeneralAccess,
  overrides: Partial<{
    ownerId: string | null
    deletedAt: Date | null
    purged: boolean
  }> = {}
) => ({
  generalAccess,
  ...generalAccessToLegacyFlags(generalAccess),
  ownerId: OWNER_ID,
  deletedAt: null,
  ...overrides
})

describe('resolveDocumentAccess orthogonal matrix', () => {
  const matrix: Array<{
    generalAccess: GeneralAccess
    grantRole: DocumentRole | null
    expectedEffective: 'view' | 'comment' | 'edit' | 'full'
  }> = [
    { generalAccess: 'view', grantRole: null, expectedEffective: 'view' },
    { generalAccess: 'view', grantRole: 'view', expectedEffective: 'view' },
    { generalAccess: 'view', grantRole: 'comment', expectedEffective: 'comment' },
    { generalAccess: 'view', grantRole: 'edit', expectedEffective: 'edit' },
    { generalAccess: 'view', grantRole: 'full', expectedEffective: 'full' },
    { generalAccess: 'comment', grantRole: null, expectedEffective: 'comment' },
    { generalAccess: 'comment', grantRole: 'view', expectedEffective: 'comment' },
    { generalAccess: 'comment', grantRole: 'comment', expectedEffective: 'comment' },
    { generalAccess: 'comment', grantRole: 'edit', expectedEffective: 'edit' },
    { generalAccess: 'comment', grantRole: 'full', expectedEffective: 'full' },
    { generalAccess: 'edit', grantRole: null, expectedEffective: 'edit' },
    { generalAccess: 'edit', grantRole: 'view', expectedEffective: 'edit' },
    { generalAccess: 'edit', grantRole: 'comment', expectedEffective: 'edit' },
    { generalAccess: 'edit', grantRole: 'edit', expectedEffective: 'edit' },
    { generalAccess: 'edit', grantRole: 'full', expectedEffective: 'full' },
    { generalAccess: 'invite', grantRole: 'view', expectedEffective: 'view' },
    { generalAccess: 'invite', grantRole: 'comment', expectedEffective: 'comment' },
    { generalAccess: 'invite', grantRole: 'edit', expectedEffective: 'edit' },
    { generalAccess: 'invite', grantRole: 'full', expectedEffective: 'full' }
  ]

  test('computes max(generalFloor, personalRole) while preserving lower storedGrantRole', () => {
    for (const row of matrix) {
      const grant = row.grantRole
        ? { role: row.grantRole, revokedAt: null, expiresAt: FUTURE }
        : null
      const res = resolveDocumentAccess(makeMeta(row.generalAccess), { userId: USER_ID }, grant, {
        now: NOW
      })
      expect(res).toEqual({
        status: 'allow',
        generalAccess: row.generalAccess,
        effectiveRole: row.expectedEffective,
        storedGrantRole: row.grantRole
      })
    }
  })

  test('resolves owner above every general access level with null storedGrantRole', () => {
    for (const generalAccess of ['edit', 'comment', 'view', 'invite'] as const) {
      expect(resolveDocumentAccess(makeMeta(generalAccess), { userId: OWNER_ID })).toEqual({
        status: 'allow',
        generalAccess,
        effectiveRole: 'owner',
        storedGrantRole: null
      })
    }
  })

  test('handles revoked, expired, deleted, purged, anonymous, and lookup failure cases', () => {
    // Deleted and purged always return not-found, even for the owner.
    expect(
      resolveDocumentAccess(makeMeta('edit', { deletedAt: PAST }), { userId: OWNER_ID })
    ).toEqual({ status: 'not-found' })
    expect(resolveDocumentAccess(makeMeta('edit', { purged: true }), { userId: OWNER_ID })).toEqual(
      { status: 'not-found' }
    )
    expect(resolveDocumentAccess(null, { userId: OWNER_ID })).toEqual({ status: 'not-found' })

    // Grant lookup errors fail closed.
    expect(
      resolveDocumentAccess(makeMeta('invite'), { userId: USER_ID }, null, {
        grantLookupFailed: true
      })
    ).toEqual({ status: 'unavailable' })

    // Anonymous and signed-out users hit sign-in-required on Invite only, even with a grant object.
    expect(resolveDocumentAccess(makeMeta('invite'), {})).toEqual({
      status: 'sign-in-required',
      generalAccess: 'invite'
    })
    expect(
      resolveDocumentAccess(
        makeMeta('invite'),
        { userId: USER_ID, isAnonymous: true },
        { role: 'full', revokedAt: null, expiresAt: null }
      )
    ).toEqual({ status: 'sign-in-required', generalAccess: 'invite' })

    // Signed-in non-owner without an active grant is denied on Invite only.
    expect(resolveDocumentAccess(makeMeta('invite'), { userId: USER_ID }, null)).toEqual({
      status: 'denied',
      generalAccess: 'invite'
    })

    // Revoked and expired (expiresAt <= now) grants count as none.
    expect(
      resolveDocumentAccess(
        makeMeta('invite'),
        { userId: USER_ID },
        { role: 'edit', revokedAt: PAST, expiresAt: null },
        { now: NOW }
      )
    ).toEqual({ status: 'denied', generalAccess: 'invite' })

    expect(
      resolveDocumentAccess(
        makeMeta('invite'),
        { userId: USER_ID },
        { role: 'edit', revokedAt: null, expiresAt: NOW },
        { now: NOW }
      )
    ).toEqual({ status: 'denied', generalAccess: 'invite' })

    expect(
      resolveDocumentAccess(
        makeMeta('view'),
        { userId: USER_ID },
        { role: 'edit', revokedAt: null, expiresAt: PAST },
        { now: NOW }
      )
    ).toEqual({
      status: 'allow',
      generalAccess: 'view',
      effectiveRole: 'view',
      storedGrantRole: null
    })
  })

  test('verifies role ranking, narrowing detection, and legacy lockstep mapping', () => {
    expect(hasRoleAtLeast('owner', 'full')).toBe(true)
    expect(hasRoleAtLeast('full', 'edit')).toBe(true)
    expect(hasRoleAtLeast('edit', 'edit')).toBe(true)
    expect(hasRoleAtLeast('comment', 'edit')).toBe(false)
    expect(hasRoleAtLeast('comment', 'comment')).toBe(true)
    expect(hasRoleAtLeast('view', 'comment')).toBe(false)
    expect(hasRoleAtLeast('none', 'view')).toBe(false)

    expect(isAccessNarrowing('edit', 'comment')).toBe(true)
    expect(isAccessNarrowing('comment', 'view')).toBe(true)
    expect(isAccessNarrowing('view', 'invite')).toBe(true)
    expect(isAccessNarrowing('invite', 'view')).toBe(false)
    expect(isAccessNarrowing('comment', 'comment')).toBe(false)

    expect(generalAccessToLegacyFlags('edit')).toEqual({ isPrivate: false, readOnly: false })
    expect(generalAccessToLegacyFlags('comment')).toEqual({ isPrivate: false, readOnly: true })
    expect(generalAccessToLegacyFlags('view')).toEqual({ isPrivate: false, readOnly: true })
    expect(generalAccessToLegacyFlags('invite')).toEqual({ isPrivate: true, readOnly: false })

    // Preserves view when legacy readOnly stays true on a public doc.
    expect(
      resolveNextAccessFromLegacyFlags({
        existing: { generalAccess: 'view', isPrivate: false, readOnly: true },
        readOnly: true
      })
    ).toEqual({ generalAccess: 'view', isPrivate: false, readOnly: true })
  })
})

describe('padLink openableSlug and audience with active grants', () => {
  const inviteRow = (grants: PadLinkRow['grants']): PadLinkRow => ({
    documentId: 'DocInvite1234567890',
    slug: 'secret-roadmap',
    title: 'Secret roadmap',
    generalAccess: 'invite',
    isPrivate: true,
    ownerId: OWNER_ID,
    deletedAt: null,
    grants
  })

  test('allows active grant holders to open Invite only pad links and blocks revoked or expired grants', () => {
    const active = inviteRow([
      { userId: USER_ID, role: 'view', revokedAt: null, expiresAt: FUTURE }
    ])
    expect(openableSlug(active, OWNER_ID, NOW)).toBe('secret-roadmap')
    expect(openableSlug(active, USER_ID, NOW)).toBe('secret-roadmap')
    expect(openableSlug(active, '33333333-3333-4333-8333-333333333333', NOW)).toBeNull()

    const revoked = inviteRow([{ userId: USER_ID, role: 'edit', revokedAt: PAST, expiresAt: null }])
    expect(openableSlug(revoked, USER_ID, NOW)).toBeNull()

    const expired = inviteRow([{ userId: USER_ID, role: 'edit', revokedAt: null, expiresAt: NOW }])
    expect(openableSlug(expired, USER_ID, NOW)).toBeNull()
  })

  test('switches content-change fan-out from owner-only to granted when active grants exist', () => {
    const solo = resolveContentChangeAudience(inviteRow([]), NOW)
    expect(solo).toEqual({ kind: 'owner', onlyUser: OWNER_ID })

    const shared = resolveContentChangeAudience(
      inviteRow([{ userId: USER_ID, role: 'comment', revokedAt: null, expiresAt: null }]),
      NOW
    )
    expect(shared).toEqual({ kind: 'granted' })
    if (shared.kind === 'none') throw new Error('expected granted audience')

    const rpc = buildContentChangeRpcParams({
      documentId: 'DocInvite1234567890',
      slug: 'secret-roadmap',
      appUrl: 'https://docs.plus',
      audience: shared,
      contributors: [OWNER_ID],
      actorId: OWNER_ID,
      occupantUserIds: []
    })
    expect(rpc.p_only_user).toBeNull()
  })
})

describe('owner helpers, invite floor helpers, unified gate, and Agent access', () => {
  test('owner helpers reject anonymous and missing users', () => {
    expect(isDocumentOwner({ ownerId: OWNER_ID }, OWNER_ID)).toBe(true)
    expect(isDocumentOwner({ ownerId: OWNER_ID }, USER_ID)).toBe(false)
    expect(isDocumentOwner({ ownerId: null }, OWNER_ID)).toBe(false)
    expect(isOpenDocument({ ownerId: null })).toBe(true)
    expect(isOpenDocument({ ownerId: OWNER_ID })).toBe(false)

    expect(firstEditOwner({ sub: OWNER_ID, email: 'a@b.test', is_anonymous: false })).toEqual({
      ownerId: OWNER_ID,
      email: 'a@b.test'
    })
    expect(firstEditOwner({ sub: OWNER_ID, email: 'a@b.test', is_anonymous: true })).toEqual({
      ownerId: null,
      email: null
    })
    expect(firstEditOwner(null)).toEqual({ ownerId: null, email: null })
  })

  test('inviteLinkRolesAtOrBelowFloor mirrors isInviteLinkRoleAboveFloor across every floor', () => {
    expect(inviteLinkRolesAtOrBelowFloor('invite')).toEqual([])
    expect(inviteLinkRolesAtOrBelowFloor('view')).toEqual(['view'])
    expect(inviteLinkRolesAtOrBelowFloor('comment')).toEqual(['comment', 'view'])
    expect(inviteLinkRolesAtOrBelowFloor('edit')).toEqual(['edit', 'comment', 'view'])

    expect(isInviteLinkRoleAboveFloor('view', 'invite')).toBe(true)
    expect(isInviteLinkRoleAboveFloor('view', 'view')).toBe(false)
    expect(isInviteLinkRoleAboveFloor('comment', 'view')).toBe(true)
    expect(isInviteLinkRoleAboveFloor('edit', 'comment')).toBe(true)
    expect(isInviteLinkRoleAboveFloor('edit', 'edit')).toBe(false)
  })

  test('resolveCallerDocumentAccess skips DB query when floor or owner settles access and fails closed on DB error', async () => {
    let grantQueries = 0
    const prisma = {
      documentGrant: {
        findUnique: async () => {
          grantQueries += 1
          return { role: 'edit' as const, revokedAt: null, expiresAt: null }
        }
      }
    } as never

    // Public read skips DocumentGrant lookup.
    expect(needsGrantLookup(makeMeta('view'), { userId: USER_ID }, 'read')).toBe(false)
    const publicRead = await resolveCallerDocumentAccess(
      prisma,
      'doc-1',
      makeMeta('view'),
      { userId: USER_ID },
      { want: 'read' }
    )
    expect(publicRead).toMatchObject({ status: 'allow', effectiveRole: 'view' })
    expect(grantQueries).toBe(0)

    // Public write on view floor needs grant lookup.
    expect(needsGrantLookup(makeMeta('view'), { userId: USER_ID }, 'write')).toBe(true)
    const publicWrite = await resolveCallerDocumentAccess(
      prisma,
      'doc-1',
      makeMeta('view'),
      { userId: USER_ID },
      { want: 'write' }
    )
    expect(publicWrite).toMatchObject({
      status: 'allow',
      effectiveRole: 'edit',
      storedGrantRole: 'edit'
    })
    expect(grantQueries).toBe(1)

    // DB lookup failure fails closed to unavailable.
    const brokenPrisma = {
      documentGrant: {
        findUnique: async () => {
          throw new Error('db down')
        }
      }
    } as never
    expect(
      await resolveCallerDocumentAccess(
        brokenPrisma,
        'doc-1',
        makeMeta('invite'),
        { userId: USER_ID },
        { want: 'read' }
      )
    ).toEqual({ status: 'unavailable' })
  })

  test('Agent access checks base access before agentAccessPolicy, skips unnecessary grant reads, and enforces storedGrantRole on collaborators_edit', () => {
    // Invite-only non-owner ALWAYS needs grant lookup even when disabled (no existence oracle).
    expect(
      needsAgentGrantLookup(
        { ...makeMeta('invite'), agentAccessPolicy: 'disabled' },
        { userId: USER_ID },
        'read'
      )
    ).toBe(true)
    // Public read and owner_only write skip grant lookup.
    expect(
      needsAgentGrantLookup(
        { ...makeMeta('edit'), agentAccessPolicy: 'collaborators_edit' },
        { userId: USER_ID },
        'read'
      )
    ).toBe(false)
    expect(
      needsAgentGrantLookup(
        { ...makeMeta('edit'), agentAccessPolicy: 'owner_only' },
        { userId: USER_ID },
        'write'
      )
    ).toBe(false)
    expect(
      needsAgentGrantLookup(
        { ...makeMeta('edit'), agentAccessPolicy: 'collaborators_edit' },
        { userId: USER_ID },
        'write'
      )
    ).toBe(true)

    // Unauthorized caller on disabled Invite-only doc gets not-found, never ai-disabled.
    expect(
      resolveAgentDocumentAccess(
        { ...makeMeta('invite'), agentAccessPolicy: 'disabled' },
        { userId: USER_ID },
        'read',
        null
      )
    ).toEqual({ status: 'not-found' })

    // Lookup failure surfaces unavailable (never not-found).
    expect(
      resolveAgentDocumentAccess(
        { ...makeMeta('invite'), agentAccessPolicy: 'owner_only' },
        { userId: USER_ID },
        'read',
        null,
        { grantLookupFailed: true }
      )
    ).toEqual({ status: 'unavailable' })

    // collaborators_edit requires explicit storedGrantRole >= edit, even when public floor is edit.
    expect(
      resolveAgentDocumentAccess(
        { ...makeMeta('edit'), agentAccessPolicy: 'collaborators_edit' },
        { userId: USER_ID },
        'write',
        { role: 'comment', revokedAt: null, expiresAt: null }
      )
    ).toEqual({ status: 'collaborator-edit-required' })

    expect(
      resolveAgentDocumentAccess(
        { ...makeMeta('edit'), agentAccessPolicy: 'collaborators_edit' },
        { userId: USER_ID },
        'write',
        { role: 'edit', revokedAt: null, expiresAt: null }
      )
    ).toMatchObject({ status: 'allow', effectiveRole: 'edit', storedGrantRole: 'edit' })

    // Open document refuses AI writes even under collaborators_edit.
    expect(
      resolveAgentDocumentAccess(
        { ...makeMeta('edit', { ownerId: null }), agentAccessPolicy: 'collaborators_edit' },
        { userId: USER_ID },
        'write',
        null
      )
    ).toEqual({ status: 'open-document' })
  })

  test('resolvePreservedGrantExpiry keeps active expiry on undefined and clears expired or revoked timestamps', () => {
    const active = { role: 'edit' as const, revokedAt: null, expiresAt: FUTURE }
    const expired = { role: 'edit' as const, revokedAt: null, expiresAt: PAST }
    const revoked = { role: 'edit' as const, revokedAt: PAST, expiresAt: FUTURE }

    expect(resolvePreservedGrantExpiry(active, undefined, NOW)).toEqual(FUTURE)
    expect(resolvePreservedGrantExpiry(active, null, NOW)).toBeNull()
    expect(resolvePreservedGrantExpiry(active, PAST, NOW)).toEqual(PAST)
    // Re-upserting an already-expired or revoked grant without explicit expiresAt must clear dead expiry.
    expect(resolvePreservedGrantExpiry(expired, undefined, NOW)).toBeNull()
    expect(resolvePreservedGrantExpiry(revoked, undefined, NOW)).toBeNull()
    expect(resolvePreservedGrantExpiry(null, undefined, NOW)).toBeNull()
  })

  test('planInviteOnlyGrants preserves active timed grant expiresAt on keep upserts while seeding new grants with null', () => {
    const newUserId = '33333333-3333-4333-8333-333333333333'
    const plan = planInviteOnlyGrants({
      existingActiveGrants: [{ userId: USER_ID, role: 'view', expiresAt: FUTURE }],
      keep: [
        { userId: USER_ID, role: 'edit' },
        { userId: newUserId, role: 'comment' }
      ],
      ownerId: OWNER_ID,
      prevGeneralAccess: 'view',
      now: NOW
    })

    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.upserts).toEqual([
      { userId: USER_ID, role: 'edit', expiresAt: FUTURE },
      { userId: newUserId, role: 'comment', expiresAt: null }
    ])
    expect(plan.merged).toEqual([
      { userId: USER_ID, role: 'edit', expiresAt: FUTURE },
      { userId: newUserId, role: 'comment', expiresAt: null }
    ])
  })

  test('evaluateOwnershipTransferAction enforces canonical precedence across preview, accept, and decline', () => {
    const baseTransfer = {
      documentId: 'doc-1',
      fromOwnerId: OWNER_ID,
      toEmail: 'NextOwner@Example.com',
      acceptedAt: null,
      declinedAt: null,
      cancelledAt: null,
      expiresAt: FUTURE
    }
    const baseDoc = { ownerId: OWNER_ID, deletedAt: null }

    // Trashed doc takes precedence over cancelledAt so soft-deleted pads return document-unavailable (410).
    const trashedVerdict = evaluateOwnershipTransferAction({
      transfer: { ...baseTransfer, cancelledAt: NOW },
      documentId: 'doc-1',
      doc: { ...baseDoc, deletedAt: NOW },
      callerId: USER_ID,
      callerEmail: 'nextowner@example.com',
      mode: 'accept',
      now: NOW
    })
    expect(trashedVerdict).toEqual({ ok: false, reason: 'document-unavailable' })
    if (!trashedVerdict.ok) {
      expect(toTransferMutationFailure(trashedVerdict.reason)).toEqual({
        status: 'document-unavailable'
      })
    }

    // Preview skips caller/email check; accept/decline require exact case-insensitive email match.
    expect(
      evaluateOwnershipTransferAction({
        transfer: baseTransfer,
        doc: baseDoc,
        mode: 'preview',
        now: NOW
      })
    ).toMatchObject({ ok: true })

    const mismatch = evaluateOwnershipTransferAction({
      transfer: baseTransfer,
      doc: baseDoc,
      callerId: USER_ID,
      callerEmail: 'wrong@example.com',
      mode: 'decline',
      now: NOW
    })
    expect(mismatch).toEqual({ ok: false, reason: 'email-mismatch' })
    if (!mismatch.ok) {
      expect(toTransferMutationFailure(mismatch.reason)).toEqual({
        status: 'email-mismatch-forbidden'
      })
    }

    expect(
      evaluateOwnershipTransferAction({
        transfer: baseTransfer,
        doc: baseDoc,
        callerId: OWNER_ID,
        callerEmail: 'nextowner@example.com',
        mode: 'accept',
        now: NOW
      })
    ).toEqual({ ok: false, reason: 'caller-is-owner' })

    expect(
      evaluateOwnershipTransferAction({
        transfer: { ...baseTransfer, expiresAt: PAST },
        doc: baseDoc,
        callerId: USER_ID,
        callerEmail: 'nextowner@example.com',
        mode: 'accept',
        now: NOW
      })
    ).toEqual({ ok: false, reason: 'expired' })

    expect(
      evaluateOwnershipTransferAction({
        transfer: baseTransfer,
        doc: baseDoc,
        callerId: USER_ID,
        callerEmail: ' nextowner@example.com ',
        mode: 'accept',
        now: NOW
      })
    ).toMatchObject({ ok: true })
  })
})
