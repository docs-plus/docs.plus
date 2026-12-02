import { describe, expect, test } from 'bun:test'

import { loadWsDocumentAccess, resolveWsAccess } from '../../src/lib/wsAccess'

describe('resolveWsAccess', () => {
  const owner = { sub: 'owner-1', is_anonymous: false }
  const nonOwner = { sub: 'other-1', is_anonymous: false }
  const anon = { sub: 'anon-1', is_anonymous: true }
  const live = { deleted: false as const }

  test('public doc allows anyone, including no user', () => {
    expect(
      resolveWsAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: null,
        lookupFailed: false,
        ...live
      })
    ).toBe('allow')
    expect(
      resolveWsAccess({
        isPrivate: false,
        ownerId: null,
        user: anon,
        lookupFailed: false,
        ...live
      })
    ).toBe('allow')
  })

  test('private doc denies anonymous and no-user', () => {
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: null,
        lookupFailed: false,
        ...live
      })
    ).toBe('deny')
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: anon,
        lookupFailed: false,
        ...live
      })
    ).toBe('deny')
  })

  test('private doc allows the owner, denies a signed-in non-owner', () => {
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: false,
        ...live
      })
    ).toBe('allow')
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: nonOwner,
        lookupFailed: false,
        ...live
      })
    ).toBe('deny')
  })

  test('private ownerless doc denies even a signed-in user (sign-in wall until backfill)', () => {
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: null,
        user: owner,
        lookupFailed: false,
        ...live
      })
    ).toBe('deny')
  })

  test('lookup failure denies ahead of the public fast-path (fail closed)', () => {
    // A public doc + owner would otherwise allow; lookupFailed must short-circuit to deny.
    expect(
      resolveWsAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: true,
        ...live
      })
    ).toBe('deny')
    expect(
      resolveWsAccess({
        isPrivate: true,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: true,
        ...live
      })
    ).toBe('deny')
  })

  test('soft-deleted docs deny even the owner on a public document', () => {
    expect(
      resolveWsAccess({
        isPrivate: false,
        ownerId: 'owner-1',
        user: owner,
        lookupFailed: false,
        deleted: true
      })
    ).toBe('deny')
  })
})

describe('loadWsDocumentAccess (1-query onAuthenticate)', () => {
  const T0 = new Date('2026-12-01T10:00:00.000Z')

  test('executes exactly one SQL query across draft, active, trashed, and purged states', async () => {
    const cases = [
      {
        name: 'brand-new draft (neither row exists)',
        row: { isPrivate: null, readOnly: null, ownerId: null, deletedAt: null, purged: false },
        expected: {
          isPrivate: false,
          readOnly: false,
          ownerId: null,
          deleted: false,
          purged: false
        }
      },
      {
        name: 'active private readOnly document',
        row: { isPrivate: true, readOnly: true, ownerId: 'u-1', deletedAt: null, purged: false },
        expected: { isPrivate: true, readOnly: true, ownerId: 'u-1', deleted: false, purged: false }
      },
      {
        name: 'soft-deleted document',
        row: { isPrivate: false, readOnly: false, ownerId: 'u-1', deletedAt: T0, purged: false },
        expected: {
          isPrivate: false,
          readOnly: false,
          ownerId: 'u-1',
          deleted: true,
          purged: false
        }
      },
      {
        name: 'purged tombstone even if a metadata row re-appeared',
        row: { isPrivate: false, readOnly: false, ownerId: 'u-1', deletedAt: null, purged: true },
        expected: { isPrivate: false, readOnly: false, ownerId: 'u-1', deleted: true, purged: true }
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

      const access = await loadWsDocumentAccess(prisma, 'doc-1')
      expect(queryCount).toBe(1)
      expect(access).toEqual(c.expected)
    }
  })
})
