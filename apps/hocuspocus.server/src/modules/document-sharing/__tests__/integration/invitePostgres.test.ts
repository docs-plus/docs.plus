import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import type { Logger } from 'pino'

import { searchDocuments } from '../../../../api/services/documentSearch.service'
import { setDocumentFavorite } from '../../../../api/services/documents.service'
import { PrismaClient } from '../../../../generated/prisma/client'
import { signInviteLinkToken } from '../../domain/inviteTokens'
import { createOrGetInviteLink, resetInviteLink } from '../../infra/inviteLinkStore'
import { redeemInvite } from '../../infra/inviteRedeemStore'
import { revokeDocumentGrant } from '../../infra/sharingStore'
import type { InitDeps } from '../../types'

const DATABASE_URL = process.env.DATABASE_URL
const TEST_SECRET = 'postgres-integration-invite-secret-32c'

const stubLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => stubLogger
} as unknown as Logger

let prisma: PrismaClient | null = null
let pgReady = false

const createdDocumentIds: string[] = []

const stripSslParams = (url: string): string => {
  try {
    const parsed = new URL(url)
    parsed.searchParams.delete('sslmode')
    parsed.searchParams.delete('ssl')
    return parsed.toString()
  } catch {
    return url
  }
}

beforeAll(async () => {
  if (!DATABASE_URL) return
  try {
    const adapter = new PrismaPg({ connectionString: stripSslParams(DATABASE_URL), max: 6 })
    const client = new PrismaClient({ adapter })
    await client.$queryRaw`SELECT 1`
    prisma = client
    pgReady = true
  } catch {
    pgReady = false
  }
})

afterAll(async () => {
  if (!prisma) return
  if (createdDocumentIds.length > 0) {
    await prisma.documentPurgeTombstone.deleteMany({
      where: { documentId: { in: createdDocumentIds } }
    })
    await prisma.documentMetadata.deleteMany({
      where: { documentId: { in: createdDocumentIds } }
    })
  }
  await prisma.$disconnect()
})

const createTestDoc = async (
  ownerId: string | null,
  overrides: {
    generalAccess?: 'edit' | 'comment' | 'view' | 'invite'
    isPrivate?: boolean
    lastOpenedAt?: Date | null
    updatedAt?: Date
  } = {}
) => {
  const id = `PgInv${randomUUID().replace(/-/g, '').slice(0, 14)}`
  createdDocumentIds.push(id)
  const generalAccess = overrides.generalAccess ?? 'invite'
  await prisma!.documentMetadata.create({
    data: {
      documentId: id,
      slug: `pg-inv-${id.toLowerCase()}`,
      title: `Doc ${id}`,
      ownerId,
      generalAccess,
      isPrivate: overrides.isPrivate ?? generalAccess === 'invite',
      readOnly: generalAccess === 'comment' || generalAccess === 'view',
      lastOpenedAt: overrides.lastOpenedAt ?? null,
      ...(overrides.updatedAt ? { updatedAt: overrides.updatedAt } : {})
    }
  })
  return id
}

describe('real Postgres invites, constraints, advisory locks & shared scope', () => {
  test('enforces DB CHECK role <> full and partial unique indexes on invite links and email invites', async () => {
    if (!pgReady || !prisma) return

    const ownerId = randomUUID()
    const documentId = await createTestDoc(ownerId)
    const expiresAt = new Date(Date.now() + 7 * 86_400_000)

    // DB CHECK constraint rejects `role = 'full'` on DocumentInviteLink.
    await expect(
      Promise.resolve(
        prisma.documentInviteLink.create({
          data: { documentId, role: 'full', createdBy: ownerId, expiresAt }
        })
      )
    ).rejects.toThrow()

    // Partial unique index allows only one active unrevoked link per (documentId, role).
    const firstLink = await prisma.documentInviteLink.create({
      data: { documentId, role: 'edit', createdBy: ownerId, expiresAt }
    })
    await expect(
      Promise.resolve(
        prisma.documentInviteLink.create({
          data: { documentId, role: 'edit', createdBy: ownerId, expiresAt }
        })
      )
    ).rejects.toThrow()

    // Once revoked, creating a replacement link for the same role succeeds.
    await prisma.documentInviteLink.update({
      where: { id: firstLink.id },
      data: { revokedAt: new Date() }
    })
    const secondLink = await prisma.documentInviteLink.create({
      data: { documentId, role: 'edit', createdBy: ownerId, expiresAt }
    })
    expect(secondLink.id).not.toBe(firstLink.id)

    // Partial unique index allows only one open pending email invite per (documentId, email).
    const firstEmail = await prisma.documentEmailInvite.create({
      data: {
        documentId,
        email: 'dup@example.com',
        role: 'view',
        invitedBy: ownerId,
        expiresAt
      }
    })
    await expect(
      Promise.resolve(
        prisma.documentEmailInvite.create({
          data: {
            documentId,
            email: 'dup@example.com',
            role: 'edit',
            invitedBy: ownerId,
            expiresAt
          }
        })
      )
    ).rejects.toThrow()

    await prisma.documentEmailInvite.update({
      where: { id: firstEmail.id },
      data: { revokedAt: new Date() }
    })
    const secondEmail = await prisma.documentEmailInvite.create({
      data: {
        documentId,
        email: 'dup@example.com',
        role: 'edit',
        invitedBy: ownerId,
        expiresAt
      }
    })
    expect(secondEmail.id).not.toBe(firstEmail.id)
  })

  test('serializes concurrent invite redeem and grant revoke with zero split-brain and blocks old links after revoke', async () => {
    if (!pgReady || !prisma) return

    const ownerId = randomUUID()
    const targetUserId = randomUUID()
    const documentId = await createTestDoc(ownerId)

    const mirrorState = new Map<string, string>()
    const mirrorKey = `${documentId}:${targetUserId}`
    let inCriticalSection = 0
    let maxOverlap = 0

    const makeDeps = (nowDate?: Date): InitDeps => ({
      prisma: prisma!,
      logger: stubLogger,
      inviteLinkSecret: TEST_SECRET,
      appUrl: 'https://docs.plus',
      mirror: {
        upsertGrant: async (params) => {
          inCriticalSection += 1
          maxOverlap = Math.max(maxOverlap, inCriticalSection)
          await Bun.sleep(20)
          mirrorState.set(`${params.documentId}:${params.userId}`, params.role)
          inCriticalSection -= 1
        },
        deleteGrant: async (params) => {
          inCriticalSection += 1
          maxOverlap = Math.max(maxOverlap, inCriticalSection)
          await Bun.sleep(20)
          mirrorState.delete(`${params.documentId}:${params.userId}`)
          inCriticalSection -= 1
        }
      },
      stampMembersLeft: async () => {},
      publishAccessEvent: async () => ({ delivered: true }),
      ...(nowDate ? { now: () => nowDate } : {})
    })

    const t0 = new Date('2026-12-07T10:00:00.000Z')
    const linkRes = await createOrGetInviteLink(makeDeps(t0), {
      documentId,
      requesterId: ownerId,
      role: 'edit',
      expiryDays: 7
    })
    expect(linkRes.status).toBe('ok')
    if (linkRes.status !== 'ok') throw new Error('expected ok')
    const oldToken = signInviteLinkToken(linkRes.data.id, TEST_SECRET)

    // Redeem initially, then race redeem against revoke using a fresh link per wave.
    const firstRedeem = await redeemInvite(makeDeps(new Date(t0.getTime() + 1000)), {
      token: oldToken,
      callerId: targetUserId,
      callerEmail: 'target@example.com'
    })
    expect(firstRedeem.status).toBe('ok')

    for (let wave = 0; wave < 3; wave++) {
      const resetTime = new Date(t0.getTime() + (wave + 2) * 60_000)
      const reset = await resetInviteLink(makeDeps(resetTime), {
        documentId,
        requesterId: ownerId,
        role: 'edit',
        expiryDays: 7,
        consumeResetBudget: async () => ({ kind: 'allowed' })
      })
      if (reset.status !== 'ok') throw new Error('expected ok reset')
      const waveToken = signInviteLinkToken(reset.data.id, TEST_SECRET)

      const opTime = new Date(resetTime.getTime() + 5_000)
      await Promise.all([
        redeemInvite(makeDeps(opTime), {
          token: waveToken,
          callerId: targetUserId,
          callerEmail: 'target@example.com'
        }),
        revokeDocumentGrant(makeDeps(opTime), {
          documentId,
          requesterId: ownerId,
          targetUserId,
          selfLeave: false
        })
      ])

      const row = await prisma.documentGrant.findUnique({
        where: { documentId_userId: { documentId, userId: targetUserId } }
      })
      const mirrorRole = mirrorState.get(mirrorKey) ?? null
      const prismaActiveRole = row && row.revokedAt == null ? row.role : null
      expect(mirrorRole).toBe(prismaActiveRole)
    }

    expect(maxOverlap).toBe(1)

    // Ensure grant is revoked at tRevoke; old link minted at t0 must be rejected.
    const tRevoke = new Date(t0.getTime() + 10 * 60_000)
    await prisma.documentGrant.upsert({
      where: { documentId_userId: { documentId, userId: targetUserId } },
      create: {
        documentId,
        userId: targetUserId,
        role: 'edit',
        grantedBy: ownerId,
        revokedAt: tRevoke
      },
      update: { revokedAt: tRevoke }
    })

    // Unrevoke old link row directly to prove the `createdAt > revokedAt` check itself blocks it.
    await prisma.documentInviteLink.updateMany({
      where: { documentId, role: 'edit', revokedAt: null },
      data: { revokedAt: tRevoke }
    })
    await prisma.documentInviteLink.update({
      where: { id: linkRes.data.id },
      data: { revokedAt: null }
    })

    const blocked = await redeemInvite(makeDeps(new Date(tRevoke.getTime() + 1000)), {
      token: oldToken,
      callerId: targetUserId,
      callerEmail: 'target@example.com'
    })
    expect(blocked.status).toBe('invalid')

    // A reset link created after revocation can re-admit the user.
    const tAfter = new Date(tRevoke.getTime() + 60_000)
    const fresh = await resetInviteLink(makeDeps(tAfter), {
      documentId,
      requesterId: ownerId,
      role: 'edit',
      expiryDays: 7,
      consumeResetBudget: async () => ({ kind: 'allowed' })
    })
    if (fresh.status !== 'ok') throw new Error('expected ok')
    const freshToken = signInviteLinkToken(fresh.data.id, TEST_SECRET)

    const readmitted = await redeemInvite(makeDeps(new Date(tAfter.getTime() + 1000)), {
      token: freshToken,
      callerId: targetUserId,
      callerEmail: 'target@example.com'
    })
    expect(readmitted.status).toBe('ok')
    if (readmitted.status === 'ok') {
      expect(readmitted.data.status).toBe('granted')
    }
  })

  test('shared and joined scopes never overlap, strip owner lastOpenedAt, and favorite fails with forbidden after revoke', async () => {
    if (!pgReady || !prisma) return

    const me = randomUUID()
    const ownerB = randomUUID()
    const ownerStamp = new Date('2026-12-06T15:00:00.000Z')

    const ownedId = await createTestDoc(me, {
      generalAccess: 'edit',
      isPrivate: false,
      lastOpenedAt: ownerStamp,
      updatedAt: new Date('2026-12-07T08:00:00.000Z')
    })
    const sharedInviteOnlyId = await createTestDoc(ownerB, {
      generalAccess: 'invite',
      isPrivate: true,
      lastOpenedAt: ownerStamp,
      updatedAt: new Date('2026-12-07T09:00:00.000Z')
    })
    const sharedPublicAlsoJoinedId = await createTestDoc(ownerB, {
      generalAccess: 'edit',
      isPrivate: false,
      lastOpenedAt: ownerStamp,
      updatedAt: new Date('2026-12-07T10:00:00.000Z')
    })
    const pureJoinedId = await createTestDoc(ownerB, {
      generalAccess: 'edit',
      isPrivate: false,
      lastOpenedAt: ownerStamp,
      updatedAt: new Date('2026-12-07T11:00:00.000Z')
    })
    const revokedSharedId = await createTestDoc(ownerB, {
      generalAccess: 'invite',
      isPrivate: true,
      updatedAt: new Date('2026-12-07T12:00:00.000Z')
    })

    await prisma.documentGrant.createMany({
      data: [
        { documentId: sharedInviteOnlyId, userId: me, role: 'edit', grantedBy: ownerB },
        { documentId: sharedPublicAlsoJoinedId, userId: me, role: 'comment', grantedBy: ownerB },
        {
          documentId: revokedSharedId,
          userId: me,
          role: 'view',
          grantedBy: ownerB,
          revokedAt: new Date('2026-12-07T07:00:00.000Z')
        }
      ]
    })

    const joinedIds = [ownedId, sharedPublicAlsoJoinedId, pureJoinedId, revokedSharedId]

    // Active grantee can favorite a shared doc, pinning it first in `shared`.
    const favOk = await setDocumentFavorite(prisma, sharedInviteOnlyId, me, true)
    expect(favOk).toEqual({ status: 'ok', documentId: sharedInviteOnlyId, isFavorite: true })

    const shared = await searchDocuments(prisma, {
      requesterId: me,
      membership: { scope: 'shared', documentIds: [] },
      limit: 50,
      offset: 0
    })
    const sharedIds = shared.docs.map((d) => d.documentId)
    expect(sharedIds).toEqual([sharedInviteOnlyId, sharedPublicAlsoJoinedId])

    const byId = Object.fromEntries(shared.docs.map((d) => [d.documentId, d]))
    expect(byId[sharedInviteOnlyId]).toMatchObject({
      myRole: 'edit',
      generalAccess: 'invite',
      isFavorite: true
    })
    expect('ownerDisplay' in byId[sharedInviteOnlyId]).toBe(true)
    expect('lastOpenedAt' in byId[sharedInviteOnlyId]).toBe(false)
    expect('lastOpenedAt' in byId[sharedPublicAlsoJoinedId]).toBe(false)

    // `joined` strictly excludes every document where caller holds an active grant.
    const joined = await searchDocuments(prisma, {
      requesterId: me,
      membership: { scope: 'joined', documentIds: joinedIds },
      limit: 50,
      offset: 0
    })
    const joinedResultIds = joined.docs.map((d) => d.documentId)
    expect(joinedResultIds).toEqual([pureJoinedId])
    expect(joinedResultIds.some((id) => sharedIds.includes(id))).toBe(false)

    // `all` includes owned, active shared (including Invite only), and pure joined docs.
    const all = await searchDocuments(prisma, {
      requesterId: me,
      membership: { scope: 'all', documentIds: joinedIds },
      limit: 50,
      offset: 0
    })
    const allIds = all.docs.map((d) => d.documentId).sort()
    expect(allIds).toEqual(
      [ownedId, sharedInviteOnlyId, sharedPublicAlsoJoinedId, pureJoinedId].sort()
    )

    // Revoking the grant immediately revokes Favorite permission (403).
    await prisma.documentGrant.update({
      where: { documentId_userId: { documentId: sharedInviteOnlyId, userId: me } },
      data: { revokedAt: new Date() }
    })
    const favAfterRevoke = await setDocumentFavorite(prisma, sharedInviteOnlyId, me, false)
    expect(favAfterRevoke).toEqual({ status: 'forbidden' })
  })
})
