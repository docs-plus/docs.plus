import { describe, expect, test } from 'bun:test'

import { type AnchorPrismaClient, resolveDocumentAnchor } from '../documentAnchor'

interface FakeRow {
  id: number
  documentId: string
  version: number
  createdAt: Date
}

interface FakeFindFirstArgs {
  where: { documentId: string; createdAt?: { lte?: Date } }
  orderBy?: Array<{ createdAt?: 'asc' | 'desc'; version?: 'asc' | 'desc' }>
}

const makeAnchorPrisma = (rows: FakeRow[]) => {
  const calls: Array<{ where: unknown; orderBy: unknown }> = []
  const prisma = {
    documents: {
      findFirst: async (args: FakeFindFirstArgs) => {
        calls.push({ where: args.where, orderBy: args.orderBy })
        const matching = rows.filter((row) => {
          if (row.documentId !== args.where.documentId) return false
          if (args.where.createdAt?.lte) {
            return row.createdAt.getTime() <= args.where.createdAt.lte.getTime()
          }
          return true
        })
        if (matching.length === 0) return null
        const desc = args.orderBy?.[0]?.createdAt === 'desc'
        matching.sort((a, b) =>
          desc
            ? b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version
            : a.createdAt.getTime() - b.createdAt.getTime() || a.version - b.version
        )
        const top = matching[0]!
        return { id: top.id, version: top.version, createdAt: top.createdAt }
      }
    }
  } as unknown as AnchorPrismaClient
  return { prisma, calls }
}

const T0 = new Date('2026-12-01T10:00:00.000Z')
const atMin = (m: number) => new Date(T0.getTime() + m * 60_000)

describe('resolveDocumentAnchor', () => {
  const rows: FakeRow[] = [
    { id: 10, documentId: 'doc-1', version: 2, createdAt: atMin(10) },
    { id: 11, documentId: 'doc-1', version: 3, createdAt: atMin(10) }, // same timestamp tiebreak
    { id: 12, documentId: 'doc-1', version: 4, createdAt: atMin(20) }
  ]

  test('breaks createdAt ties by highest version DESC', async () => {
    const { prisma, calls } = makeAnchorPrisma(rows)
    const result = await resolveDocumentAnchor(prisma, 'doc-1', atMin(10))
    expect(result).toEqual({
      anchor: { id: 11, version: 3, createdAt: atMin(10) },
      baselinePruned: false
    })
    expect(calls).toHaveLength(1)
  })

  test('preserves null when since predates surviving rows and fallbackToOldest is false (CLAUDE.md:128)', async () => {
    const { prisma, calls } = makeAnchorPrisma(rows)
    const result = await resolveDocumentAnchor(prisma, 'doc-1', atMin(0), {
      fallbackToOldest: false
    })
    expect(result).toEqual({ anchor: null, baselinePruned: false })
    expect(calls).toHaveLength(1)
  })

  test('falls back to oldest surviving row with baselinePruned=true when opted in', async () => {
    const { prisma, calls } = makeAnchorPrisma(rows)
    const result = await resolveDocumentAnchor(prisma, 'doc-1', atMin(0), {
      fallbackToOldest: true
    })
    expect(result).toEqual({
      anchor: { id: 10, version: 2, createdAt: atMin(10) },
      baselinePruned: true
    })
    expect(calls).toHaveLength(2)
  })

  test('returns null with baselinePruned=false when document has no rows or since is invalid', async () => {
    const { prisma, calls } = makeAnchorPrisma([])
    expect(
      await resolveDocumentAnchor(prisma, 'doc-1', atMin(0), { fallbackToOldest: true })
    ).toEqual({
      anchor: null,
      baselinePruned: false
    })
    expect(calls).toHaveLength(2)

    const { prisma: prisma2, calls: calls2 } = makeAnchorPrisma(rows)
    expect(await resolveDocumentAnchor(prisma2, 'doc-1', new Date('invalid'))).toEqual({
      anchor: null,
      baselinePruned: false
    })
    expect(calls2).toHaveLength(0)
  })
})
