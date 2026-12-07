import { describe, expect, test } from 'bun:test'

import {
  type DocumentRole,
  type GeneralAccess,
  generalAccessToLegacyFlags,
  hasRoleAtLeast,
  isAccessNarrowing,
  resolveDocumentAccess,
  resolveNextAccessFromLegacyFlags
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
    expect(shared).toEqual({ kind: 'granted', grantedUserIds: [USER_ID] })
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
