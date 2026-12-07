import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import type { Logger } from 'pino'

import { PrismaClient } from '../../../../generated/prisma/client'
import { AppError } from '../../../../lib/errors'
import { loadWsDocumentAccess } from '../../../../lib/wsAccess'
import { revokeDocumentGrant, upsertDocumentGrant } from '../../infra/sharingStore'
import type { InitDeps } from '../../types'

const DATABASE_URL = process.env.DATABASE_URL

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

const createTestDoc = async (ownerId: string) => {
  const id = `PgShare${randomUUID().replace(/-/g, '').slice(0, 12)}`
  createdDocumentIds.push(id)
  await prisma!.documentMetadata.create({
    data: {
      documentId: id,
      slug: `pg-share-${id.toLowerCase()}`,
      title: 'Postgres Share Race Test',
      ownerId,
      generalAccess: 'invite',
      isPrivate: true,
      readOnly: false
    }
  })
  return id
}

describe('document-sharing real Postgres advisory locks and rollback', () => {
  test('serializes concurrent grant and revoke on one (documentId, userId) so mirror and Prisma stay aligned', async () => {
    if (!pgReady || !prisma) return

    const ownerId = randomUUID()
    const targetUserId = randomUUID()
    const documentId = await createTestDoc(ownerId)

    // In-memory stand-in for public.document_access_grants with realistic latency.
    const mirrorState = new Map<string, string>()
    const mirrorKey = `${documentId}:${targetUserId}`
    let inCriticalSection = 0
    let maxOverlap = 0

    const makeDeps = (): InitDeps => ({
      prisma: prisma!,
      logger: stubLogger,
      mirror: {
        upsertGrant: async (params) => {
          inCriticalSection += 1
          maxOverlap = Math.max(maxOverlap, inCriticalSection)
          await Bun.sleep(25)
          mirrorState.set(`${params.documentId}:${params.userId}`, params.role)
          inCriticalSection -= 1
        },
        deleteGrant: async (params) => {
          inCriticalSection += 1
          maxOverlap = Math.max(maxOverlap, inCriticalSection)
          await Bun.sleep(25)
          mirrorState.delete(`${params.documentId}:${params.userId}`)
          inCriticalSection -= 1
        }
      },
      stampMembersLeft: async () => {},
      publishAccessEvent: async () => ({ delivered: true })
    })

    // Seed an active grant first.
    const seed = await upsertDocumentGrant(makeDeps(), {
      documentId,
      requesterId: ownerId,
      targetUserId,
      role: 'view'
    })
    expect(seed.status).toBe('ok')

    // Run concurrent PATCH and DELETE races across 4 waves.
    for (let wave = 0; wave < 4; wave++) {
      await Promise.all([
        upsertDocumentGrant(makeDeps(), {
          documentId,
          requesterId: ownerId,
          targetUserId,
          role: wave % 2 === 0 ? 'edit' : 'comment'
        }),
        revokeDocumentGrant(makeDeps(), {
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

      // Mirror and Prisma MUST agree after every race wave (zero split-brain).
      expect(mirrorRole).toBe(prismaActiveRole)
    }

    // Advisory lock strictly prevented overlapping critical sections.
    expect(maxOverlap).toBe(1)
  })

  test('rolls back Prisma transaction completely when Supabase mirror fails with 503', async () => {
    if (!pgReady || !prisma) return

    const ownerId = randomUUID()
    const targetUserId = randomUUID()
    const documentId = await createTestDoc(ownerId)

    const mirrorErr = () =>
      new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

    // Failed mirror upsert leaves zero DocumentGrant row in Postgres.
    await expect(
      upsertDocumentGrant(
        {
          prisma,
          logger: stubLogger,
          mirror: {
            upsertGrant: async () => {
              throw mirrorErr()
            }
          },
          publishAccessEvent: async () => ({ delivered: true })
        },
        { documentId, requesterId: ownerId, targetUserId, role: 'edit' }
      )
    ).rejects.toMatchObject({ statusCode: 503 })

    expect(
      await prisma.documentGrant.findUnique({
        where: { documentId_userId: { documentId, userId: targetUserId } }
      })
    ).toBeNull()

    // Seed active grant, then fail mirror delete: Prisma row must remain unrevoked.
    await prisma.documentGrant.create({
      data: { documentId, userId: targetUserId, role: 'edit', grantedBy: ownerId }
    })

    await expect(
      revokeDocumentGrant(
        {
          prisma,
          logger: stubLogger,
          mirror: {
            deleteGrant: async () => {
              throw mirrorErr()
            }
          },
          stampMembersLeft: async () => {},
          publishAccessEvent: async () => ({ delivered: true })
        },
        { documentId, requesterId: ownerId, targetUserId, selfLeave: false }
      )
    ).rejects.toMatchObject({ statusCode: 503 })

    const surviving = await prisma.documentGrant.findUnique({
      where: { documentId_userId: { documentId, userId: targetUserId } }
    })
    expect(surviving?.revokedAt).toBeNull()
  })

  test('loadWsDocumentAccess reads metadata, grant, and tombstone in one real SQL query', async () => {
    if (!pgReady || !prisma) return

    const ownerId = randomUUID()
    const granteeId = randomUUID()
    const documentId = await createTestDoc(ownerId)

    await prisma.documentGrant.create({
      data: { documentId, userId: granteeId, role: 'comment', grantedBy: ownerId }
    })

    const forGrantee = await loadWsDocumentAccess(prisma, documentId, granteeId)
    expect(forGrantee).toEqual({
      generalAccess: 'invite',
      isPrivate: true,
      readOnly: false,
      ownerId,
      deleted: false,
      purged: false,
      grant: { role: 'comment', revokedAt: null, expiresAt: null }
    })

    const forAnon = await loadWsDocumentAccess(prisma, documentId, null)
    expect(forAnon.grant).toBeNull()
    expect(forAnon.generalAccess).toBe('invite')
  })
})
