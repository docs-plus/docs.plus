import { describe, expect, test } from 'bun:test'

import { loadWsDocumentAccess, resolveWsDocumentAccess } from '../../src/lib/wsAccess'

describe('resolveWsDocumentAccess', () => {
  const owner = { sub: 'owner-1', is_anonymous: false }
  const nonOwner = { sub: 'other-1', is_anonymous: false }
  const anon = { sub: 'anon-1', is_anonymous: true }
  const live = { deleted: false as const }

  test('public doc allows anyone, including no user', () => {
    expect(
      resolveWsDocumentAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: null,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('allow')
    expect(
      resolveWsDocumentAccess({
        isPrivate: false,
        ownerId: null,
        user: anon,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('allow')
  })

  test('private doc denies anonymous and no-user', () => {
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: null,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('deny')
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: anon,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('deny')
  })

  test('private doc allows the owner, denies a signed-in non-owner', () => {
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('allow')
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: nonOwner,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('deny')
  })

  test('private ownerless doc denies even a signed-in user (sign-in wall until backfill)', () => {
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: null,
        user: owner,
        lookupFailed: false,
        ...live
      }).access
    ).toBe('deny')
  })

  test('lookup failure denies ahead of the public fast-path (fail closed)', () => {
    // A public doc + owner would otherwise allow; lookupFailed must short-circuit to deny.
    expect(
      resolveWsDocumentAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: true,
        ...live
      }).access
    ).toBe('deny')
    expect(
      resolveWsDocumentAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: true,
        ...live
      }).access
    ).toBe('deny')
  })

  test('soft-deleted docs deny even the owner on a public document', () => {
    expect(
      resolveWsDocumentAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: false,
        deleted: true
      }).access
    ).toBe('deny')
  })

  test('admits active grantees on Invite only docs and keeps authorizedScope binary', () => {
    const now = new Date('2026-12-07T12:00:00.000Z')
    expect(
      resolveWsDocumentAccess({
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        ownerId: 'owner-1',
        user: nonOwner,
        grant: { role: 'edit', revokedAt: null, expiresAt: null },
        lookupFailed: false,
        deleted: false,
        now
      })
    ).toEqual({
      access: 'allow',
      effectiveRole: 'edit',
      storedGrantRole: 'edit',
      readOnly: false
    })

    expect(
      resolveWsDocumentAccess({
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        ownerId: 'owner-1',
        user: nonOwner,
        grant: { role: 'comment', revokedAt: null, expiresAt: null },
        lookupFailed: false,
        deleted: false,
        now
      })
    ).toEqual({
      access: 'allow',
      effectiveRole: 'comment',
      storedGrantRole: 'comment',
      readOnly: true
    })

    expect(
      resolveWsDocumentAccess({
        generalAccess: 'invite',
        isPrivate: true,
        readOnly: false,
        ownerId: 'owner-1',
        user: nonOwner,
        grant: { role: 'edit', revokedAt: now, expiresAt: null },
        lookupFailed: false,
        deleted: false,
        now
      })
    ).toEqual({
      access: 'deny',
      reason: 'private',
      effectiveRole: 'none',
      storedGrantRole: null,
      readOnly: true
    })

    expect(
      resolveWsDocumentAccess({
        generalAccess: 'view',
        isPrivate: false,
        readOnly: true,
        ownerId: 'owner-1',
        user: nonOwner,
        grant: { role: 'full', revokedAt: null, expiresAt: null },
        lookupFailed: false,
        deleted: false,
        now
      })
    ).toEqual({
      access: 'allow',
      effectiveRole: 'full',
      storedGrantRole: 'full',
      readOnly: false
    })
  })
})

describe('loadWsDocumentAccess (1-query onAuthenticate)', () => {
  const T0 = new Date('2026-12-01T10:00:00.000Z')

  test('executes exactly one SQL query across draft, active, granted, trashed, and purged states', async () => {
    const cases = [
      {
        name: 'brand-new draft (neither row exists)',
        row: {
          generalAccess: null,
          isPrivate: null,
          readOnly: null,
          ownerId: null,
          deletedAt: null,
          purged: false,
          grantRole: null,
          grantRevokedAt: null,
          grantExpiresAt: null
        },
        expected: {
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          ownerId: null,
          deleted: false,
          purged: false,
          grant: null
        }
      },
      {
        name: 'active Invite only document with collaborator grant',
        row: {
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          ownerId: 'u-1',
          deletedAt: null,
          purged: false,
          grantRole: 'comment',
          grantRevokedAt: null,
          grantExpiresAt: null
        },
        expected: {
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false,
          ownerId: 'u-1',
          deleted: false,
          purged: false,
          grant: { role: 'comment', revokedAt: null, expiresAt: null }
        }
      },
      {
        name: 'soft-deleted document',
        row: {
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          ownerId: 'u-1',
          deletedAt: T0,
          purged: false,
          grantRole: null,
          grantRevokedAt: null,
          grantExpiresAt: null
        },
        expected: {
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          ownerId: 'u-1',
          deleted: true,
          purged: false,
          grant: null
        }
      },
      {
        name: 'purged tombstone even if a metadata row re-appeared',
        row: {
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          ownerId: 'u-1',
          deletedAt: null,
          purged: true,
          grantRole: null,
          grantRevokedAt: null,
          grantExpiresAt: null
        },
        expected: {
          generalAccess: 'edit',
          isPrivate: false,
          readOnly: false,
          ownerId: 'u-1',
          deleted: true,
          purged: true,
          grant: null
        }
      }
    ]

    for (const c of cases) {
      let queryCount = 0
      const prisma = {
        $queryRaw: async () => {
          queryCount += 1
          return [c.row]
        }
      } as unknown as Parameters<typeof loadWsDocumentAccess>[0]

      const access = await loadWsDocumentAccess(prisma, 'doc-1', 'u-2')
      expect(queryCount).toBe(1)
      expect(access).toEqual(c.expected)
    }
  })
})
