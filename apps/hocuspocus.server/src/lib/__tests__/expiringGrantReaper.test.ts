import { describe, expect, test } from 'bun:test'

import type { PrismaClient } from '../../generated/prisma/client'
import type { DocumentAccessEvent } from '../accessRealtime'
import type { GeneralAccess } from '../documentAccess'
import { createExpiringGrantReaper, reapExpiredDocumentGrant } from '../expiringGrantReaper'

const NOW = new Date('2026-12-19T12:00:00.000Z')
const PAST = new Date('2026-12-19T11:55:00.000Z')
const FUTURE = new Date('2026-12-20T12:00:00.000Z')

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {}
}

interface FakeGrantRow {
  documentId: string
  userId: string
  revokedAt: Date | null
  expiresAt: Date | null
}

interface FakeDocRow {
  documentId: string
  ownerId: string | null
  generalAccess: GeneralAccess
  isPrivate: boolean
  readOnly: boolean
}

const makeFakePrisma = (grants: FakeGrantRow[], docs: FakeDocRow[]) => {
  const grantMap = new Map(grants.map((g) => [`${g.documentId}:${g.userId}`, { ...g }]))
  const docMap = new Map(docs.map((d) => [d.documentId, { ...d }]))
  const ops: string[] = []

  const tx = {
    $executeRaw: async () => {
      ops.push('lock')
      return 1
    },
    documentGrant: {
      findUnique: async ({
        where
      }: {
        where: { documentId_userId: { documentId: string; userId: string } }
      }) => {
        const key = `${where.documentId_userId.documentId}:${where.documentId_userId.userId}`
        const row = grantMap.get(key)
        return row ? { revokedAt: row.revokedAt, expiresAt: row.expiresAt } : null
      },
      update: async ({
        where,
        data
      }: {
        where: { documentId_userId: { documentId: string; userId: string } }
        data: { revokedAt: Date }
      }) => {
        const key = `${where.documentId_userId.documentId}:${where.documentId_userId.userId}`
        const row = grantMap.get(key)
        if (!row) throw new Error('missing grant')
        ops.push(`prisma-revoke:${key}`)
        row.revokedAt = data.revokedAt
        return row
      }
    },
    documentMetadata: {
      findUnique: async ({ where }: { where: { documentId: string } }) =>
        docMap.get(where.documentId) ?? null
    }
  }

  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    documentGrant: {
      findMany: async ({
        where,
        take
      }: {
        where: { revokedAt: null; expiresAt: { lte: Date } }
        take: number
      }) =>
        [...grantMap.values()]
          .filter(
            (g) =>
              g.revokedAt === null && g.expiresAt !== null && g.expiresAt <= where.expiresAt.lte
          )
          .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime())
          .slice(0, take)
          .map(({ documentId, userId }) => ({ documentId, userId }))
    }
  } as unknown as PrismaClient

  return { prisma, grantMap, ops }
}

describe('reapExpiredDocumentGrant', () => {
  test('Invite-only doc deletes Supabase mirror first, revokes in Prisma, stamps left_at, and emits 4409', async () => {
    const { prisma, grantMap, ops } = makeFakePrisma(
      [{ documentId: 'doc-inv', userId: 'u-1', revokedAt: null, expiresAt: PAST }],
      [
        {
          documentId: 'doc-inv',
          ownerId: 'owner-1',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false
        }
      ]
    )
    const stampedLeft: Array<{ documentId: string; userIds?: readonly string[] }> = []
    const events: DocumentAccessEvent[] = []

    const outcome = await reapExpiredDocumentGrant({
      prisma,
      documentId: 'doc-inv',
      userId: 'u-1',
      now: NOW,
      logger: silentLogger,
      effects: {
        mirror: {
          deleteGrant: async ({ documentId, userId }) => {
            ops.push(`supabase-delete:${documentId}:${userId}`)
          }
        },
        stampMembersLeft: async ({ documentId, userIds }) => {
          stampedLeft.push({ documentId, userIds })
        },
        publishAccessEvent: async (event) => {
          events.push(event)
          return { delivered: true }
        }
      }
    })

    expect(outcome).toEqual({ status: 'reaped', visibility: 'invite' })
    expect(grantMap.get('doc-inv:u-1')?.revokedAt).toEqual(NOW)
    // Fail-closed ordering: Supabase mirror delete MUST precede Prisma revokedAt update.
    expect(ops.indexOf('supabase-delete:doc-inv:u-1')).toBeLessThan(
      ops.indexOf('prisma-revoke:doc-inv:u-1')
    )
    expect(stampedLeft).toEqual([{ documentId: 'doc-inv', userIds: ['u-1'] }])
    expect(events).toEqual([
      {
        documentId: 'doc-inv',
        action: 'access-removed',
        ownerId: 'owner-1',
        userIds: ['u-1'],
        timestamp: NOW.toISOString()
      }
    ])
  })

  test('Public docs skip left_at and emit targeted 4410 with readOnly matched to generalAccess floor', async () => {
    const cases: Array<{ generalAccess: GeneralAccess; expectedReadOnly: boolean }> = [
      { generalAccess: 'view', expectedReadOnly: true },
      { generalAccess: 'comment', expectedReadOnly: true },
      { generalAccess: 'edit', expectedReadOnly: false }
    ]

    for (const { generalAccess, expectedReadOnly } of cases) {
      const docId = `doc-${generalAccess}`
      const { prisma, grantMap } = makeFakePrisma(
        [{ documentId: docId, userId: 'u-2', revokedAt: null, expiresAt: PAST }],
        [
          {
            documentId: docId,
            ownerId: 'owner-1',
            generalAccess,
            isPrivate: false,
            readOnly: expectedReadOnly
          }
        ]
      )
      let leftCalls = 0
      const events: DocumentAccessEvent[] = []

      const outcome = await reapExpiredDocumentGrant({
        prisma,
        documentId: docId,
        userId: 'u-2',
        now: NOW,
        logger: silentLogger,
        effects: {
          mirror: { deleteGrant: async () => {} },
          stampMembersLeft: async () => {
            leftCalls += 1
          },
          publishAccessEvent: async (event) => {
            events.push(event)
            return { delivered: true }
          }
        }
      })

      expect(outcome).toEqual({ status: 'reaped', visibility: 'public' })
      expect(grantMap.get(`${docId}:u-2`)?.revokedAt).toEqual(NOW)
      expect(leftCalls).toBe(0)
      expect(events).toEqual([
        {
          documentId: docId,
          action: 'access-changed',
          ownerId: 'owner-1',
          userIds: ['u-2'],
          readOnly: expectedReadOnly,
          timestamp: NOW.toISOString()
        }
      ])
    }
  })

  test('skips cleanly if the grant was extended or already revoked before acquiring the lock', async () => {
    const { prisma } = makeFakePrisma(
      [
        { documentId: 'doc-ext', userId: 'u-1', revokedAt: null, expiresAt: FUTURE },
        { documentId: 'doc-rev', userId: 'u-2', revokedAt: PAST, expiresAt: PAST }
      ],
      []
    )
    let mirrorCalls = 0

    expect(
      await reapExpiredDocumentGrant({
        prisma,
        documentId: 'doc-ext',
        userId: 'u-1',
        now: NOW,
        logger: silentLogger,
        effects: {
          mirror: {
            deleteGrant: async () => {
              mirrorCalls += 1
            }
          },
          stampMembersLeft: async () => {},
          publishAccessEvent: async () => ({ delivered: true })
        }
      })
    ).toEqual({ status: 'skipped' })

    expect(
      await reapExpiredDocumentGrant({
        prisma,
        documentId: 'doc-rev',
        userId: 'u-2',
        now: NOW,
        logger: silentLogger,
        effects: {
          mirror: {
            deleteGrant: async () => {
              mirrorCalls += 1
            }
          },
          stampMembersLeft: async () => {},
          publishAccessEvent: async () => ({ delivered: true })
        }
      })
    ).toEqual({ status: 'skipped' })

    expect(mirrorCalls).toBe(0)
  })
})

describe('createExpiringGrantReaper', () => {
  test('isolates fail-closed Supabase mirror errors per grant and still reaps remaining grants', async () => {
    const { prisma, grantMap } = makeFakePrisma(
      [
        { documentId: 'doc-fail', userId: 'u-fail', revokedAt: null, expiresAt: PAST },
        { documentId: 'doc-inv', userId: 'u-inv', revokedAt: null, expiresAt: PAST },
        { documentId: 'doc-pub', userId: 'u-pub', revokedAt: null, expiresAt: PAST },
        { documentId: 'doc-live', userId: 'u-live', revokedAt: null, expiresAt: FUTURE }
      ],
      [
        {
          documentId: 'doc-fail',
          ownerId: 'o1',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false
        },
        {
          documentId: 'doc-inv',
          ownerId: 'o1',
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false
        },
        {
          documentId: 'doc-pub',
          ownerId: 'o1',
          generalAccess: 'view',
          isPrivate: false,
          readOnly: true
        }
      ]
    )

    const stampedLeft: string[] = []
    const events: DocumentAccessEvent[] = []
    const reaper = createExpiringGrantReaper({
      prisma,
      logger: silentLogger,
      now: () => NOW,
      effects: {
        mirror: {
          deleteGrant: async ({ documentId }) => {
            if (documentId === 'doc-fail') throw new Error('supabase unavailable')
          }
        },
        stampMembersLeft: async ({ documentId }) => {
          stampedLeft.push(documentId)
        },
        publishAccessEvent: async (event) => {
          events.push(event)
          return { delivered: true }
        }
      }
    })

    const summary = await reaper.run()

    expect(summary).toEqual({
      scanned: 3,
      reaped: 2,
      skipped: 0,
      failed: 1,
      evictedInviteOnly: 1,
      downgradedPublic: 1
    })
    // Failed grant stays unrevoked in Prisma so next 5-minute sweep retries it.
    expect(grantMap.get('doc-fail:u-fail')?.revokedAt).toBeNull()
    expect(grantMap.get('doc-inv:u-inv')?.revokedAt).toEqual(NOW)
    expect(grantMap.get('doc-pub:u-pub')?.revokedAt).toEqual(NOW)
    expect(grantMap.get('doc-live:u-live')?.revokedAt).toBeNull()
    expect(stampedLeft).toEqual(['doc-inv'])
    expect(events.map((e) => `${e.documentId}:${e.action}`)).toEqual([
      'doc-inv:access-removed',
      'doc-pub:access-changed'
    ])
  })
})
