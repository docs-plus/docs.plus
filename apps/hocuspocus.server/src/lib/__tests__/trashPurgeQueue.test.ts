import { describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import type { PrismaClient } from '../../generated/prisma/client'
import { trashPurgeEmptyAllJobId } from '../trashPurgeQueue'
import { processTrashPurge, type PurgeTrashFootprint } from '../trashPurgeWorker'

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {}
} as unknown as Logger

interface StubDoc {
  documentId: string
  slug: string
  ownerId: string | null
  deletedAt: Date | null
}

const createInMemoryPrisma = (initial: StubDoc[]) => {
  const rows = new Map<string, StubDoc>(initial.map((doc) => [doc.documentId, { ...doc }]))
  const findManyCalls: unknown[] = []

  const prisma = {
    documentMetadata: {
      findMany: async (args: {
        where?: { documentId?: { in: string[] }; ownerId?: string; deletedAt?: { not: null } }
        orderBy?: { deletedAt?: 'asc' | 'desc' }
        take?: number
      }) => {
        findManyCalls.push(args)
        const matching = [...rows.values()]
          .filter((doc) => {
            if (
              args.where?.documentId?.in !== undefined &&
              !args.where.documentId.in.includes(doc.documentId)
            ) {
              return false
            }
            if (args.where?.ownerId !== undefined && doc.ownerId !== args.where.ownerId) {
              return false
            }
            if (args.where?.deletedAt?.not === null && doc.deletedAt === null) {
              return false
            }
            return true
          })
          .sort((a, b) => (a.deletedAt?.getTime() ?? 0) - (b.deletedAt?.getTime() ?? 0))

        const sliced = args.take !== undefined ? matching.slice(0, args.take) : matching
        return sliced.map(({ documentId, slug }) => ({ documentId, slug }))
      }
    }
  } as unknown as PrismaClient

  return { prisma, rows, findManyCalls }
}

describe('trashPurgeQueue', () => {
  test('drains 50+ tombstones across multiple batches with no overall take cap', async () => {
    const baseTime = Date.UTC(2026, 5, 1)
    const ownerDocs: StubDoc[] = Array.from({ length: 55 }, (_, i) => ({
      documentId: `doc-${i + 1}`,
      slug: `slug-${i + 1}`,
      ownerId: 'owner-1',
      deletedAt: new Date(baseTime + i * 1000)
    }))
    // Live doc and another tenant's trashed doc must remain untouched.
    const untouchedDocs: StubDoc[] = [
      { documentId: 'live-1', slug: 'live-1', ownerId: 'owner-1', deletedAt: null },
      {
        documentId: 'other-tenant-1',
        slug: 'other-tenant-1',
        ownerId: 'owner-2',
        deletedAt: new Date(baseTime)
      }
    ]

    const { prisma, rows, findManyCalls } = createInMemoryPrisma([...ownerDocs, ...untouchedDocs])
    const purgedIds: string[] = []
    const purge: PurgeTrashFootprint = async ({ documentId, scope }) => {
      expect(scope).toEqual({ trashedByOwner: 'owner-1' })
      purgedIds.push(documentId)
      rows.delete(documentId)
      return { purged: 1 }
    }

    const result = await processTrashPurge(
      { ownerId: 'owner-1' },
      { prisma, purge, logger: silentLogger, batchSize: 20 }
    )

    expect(result).toEqual({ purged: 55, failed: 0 })
    expect(purgedIds).toHaveLength(55)
    // 55 rows / batch 20 = 3 batches (20, 20, 15).
    expect(findManyCalls).toHaveLength(3)
    expect(findManyCalls[0]).toMatchObject({
      where: { ownerId: 'owner-1', deletedAt: { not: null } },
      orderBy: { deletedAt: 'asc' },
      take: 20
    })
    expect(rows.has('live-1')).toBe(true)
    expect(rows.has('other-tenant-1')).toBe(true)
  })

  test('breaks immediately when a full batch purges nothing so failing rows cannot loop forever', async () => {
    const baseTime = Date.UTC(2026, 5, 1)
    const failingDocs: StubDoc[] = Array.from({ length: 25 }, (_, i) => ({
      documentId: `stuck-${i + 1}`,
      slug: `stuck-${i + 1}`,
      ownerId: 'owner-1',
      deletedAt: new Date(baseTime + i * 1000)
    }))

    const { prisma, findManyCalls } = createInMemoryPrisma(failingDocs)
    const purge: PurgeTrashFootprint = async () => {
      throw new Error('storage outage')
    }

    const result = await processTrashPurge(
      { ownerId: 'owner-1' },
      { prisma, purge, logger: silentLogger, batchSize: 10 }
    )

    expect(result).toEqual({ purged: 0, failed: 10 })
    // Must stop after the first all-failing batch rather than re-selecting the same 10 rows.
    expect(findManyCalls).toHaveLength(1)
  })

  test('refuses falsy ownerId so empty-all can never widen across tenants', async () => {
    const { prisma, rows, findManyCalls } = createInMemoryPrisma([
      { documentId: 'a1', slug: 'a1', ownerId: 'owner-1', deletedAt: new Date() }
    ])
    let purgeCalls = 0
    const purge: PurgeTrashFootprint = async () => {
      purgeCalls += 1
      return { purged: 1 }
    }

    const result = await processTrashPurge({ ownerId: '' }, { prisma, purge, logger: silentLogger })

    expect(result).toEqual({ purged: 0, failed: 0 })
    expect(findManyCalls).toHaveLength(0)
    expect(purgeCalls).toBe(0)
    expect(rows.has('a1')).toBe(true)
  })

  test('selection mode purges only owned soft-deleted ids in chunks and never queries empty-all', async () => {
    const { prisma, rows, findManyCalls } = createInMemoryPrisma([
      { documentId: 'mine-1', slug: 'mine-1', ownerId: 'owner-1', deletedAt: new Date() },
      { documentId: 'mine-2', slug: 'mine-2', ownerId: 'owner-1', deletedAt: new Date() },
      { documentId: 'unselected', slug: 'unselected', ownerId: 'owner-1', deletedAt: new Date() },
      { documentId: 'live', slug: 'live', ownerId: 'owner-1', deletedAt: null },
      { documentId: 'theirs', slug: 'theirs', ownerId: 'owner-2', deletedAt: new Date() }
    ])
    const purgedIds: string[] = []
    const purge: PurgeTrashFootprint = async ({ documentId, scope }) => {
      expect(scope).toEqual({ trashedByOwner: 'owner-1' })
      purgedIds.push(documentId)
      rows.delete(documentId)
      return { purged: 1 }
    }

    const result = await processTrashPurge(
      { ownerId: 'owner-1', ids: ['mine-1', 'live', 'theirs', 'missing', 'mine-2', 'mine-1'] },
      { prisma, purge, logger: silentLogger, batchSize: 3 }
    )

    expect(result).toEqual({ purged: 2, failed: 0 })
    expect(purgedIds).toEqual(['mine-1', 'mine-2'])
    expect(rows.has('unselected')).toBe(true)
    // 5 unique ids / batchSize 3 = 2 chunked findMany calls, every one scoped by documentId.in.
    expect(findManyCalls).toEqual([
      {
        where: {
          documentId: { in: ['mine-1', 'live', 'theirs'] },
          ownerId: 'owner-1',
          deletedAt: { not: null }
        },
        select: { documentId: true, slug: true }
      },
      {
        where: {
          documentId: { in: ['missing', 'mine-2'] },
          ownerId: 'owner-1',
          deletedAt: { not: null }
        },
        select: { documentId: true, slug: true }
      }
    ])

    // Explicit empty selection must never fall through to empty-all or query the DB.
    const emptyResult = await processTrashPurge(
      { ownerId: 'owner-1', ids: [] },
      { prisma, purge, logger: silentLogger }
    )
    expect(emptyResult).toEqual({ purged: 0, failed: 0 })
    expect(findManyCalls).toHaveLength(2)
  })

  test('builds a colon-free deterministic empty-all jobId per owner', () => {
    const jobId = trashPurgeEmptyAllJobId('user:123')
    expect(jobId).toBe('trash-purge-user_123')
    expect(jobId).not.toContain(':')
  })
})
