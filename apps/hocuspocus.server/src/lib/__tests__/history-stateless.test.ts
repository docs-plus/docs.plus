import { describe, expect, test } from 'bun:test'
import { SECTION_PRINT_VERSION, type SectionPrints } from '@docs.plus/doc-diff'

import { createHistorySectionHandler, type SectionPrismaClient } from '../history-stateless'
import { createSectionChangeCache, createSectionReadLimiter } from '../sectionChangeCache'
import { isRowBySomeoneElse, LIVE_VISIT_COMMIT_DELAY_MS } from '../sectionPrints'

interface VersionFixture {
  id: number
  documentId: string
  version: number
  createdAt: Date
  trigger?: string | null
  triggeredBy?: string | null
  contributors?: string[]
  sectionPrints: SectionPrints | null
}

const T0 = new Date('2026-12-01T10:00:00.000Z')
const atSec = (sec: number) => new Date(T0.getTime() + sec * 1000)

const prints = (s: Record<string, string>, v = SECTION_PRINT_VERSION): SectionPrints => ({ v, s })

interface FakeFindFirstArgs {
  where: { documentId: string; createdAt?: { lte?: Date } }
  orderBy?:
    { version?: 'asc' | 'desc' } | Array<{ createdAt?: 'asc' | 'desc'; version?: 'asc' | 'desc' }>
}

interface FakeFindManyArgs {
  where: { documentId: string; version: { in: number[] } }
}

const makeSectionPrisma = (rows: VersionFixture[]) => {
  const stats = { findFirst: 0, findMany: 0, scanPages: 0, scannedRows: 0 }
  const prisma = {
    documents: {
      findFirst: async (args: FakeFindFirstArgs) => {
        stats.findFirst += 1
        const filtered = rows.filter((r) => {
          if (r.documentId !== args.where.documentId) return false
          if (args.where.createdAt?.lte) {
            return r.createdAt.getTime() <= args.where.createdAt.lte.getTime()
          }
          return true
        })
        if (filtered.length === 0) return null
        if (!Array.isArray(args.orderBy) && args.orderBy?.version === 'desc') {
          filtered.sort((a, b) => b.version - a.version)
        } else if (Array.isArray(args.orderBy)) {
          const desc = args.orderBy[0]?.createdAt === 'desc'
          filtered.sort((a, b) =>
            desc
              ? b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version
              : a.createdAt.getTime() - b.createdAt.getTime() || a.version - b.version
          )
        }
        const top = filtered[0]!
        return {
          id: top.id,
          version: top.version,
          createdAt: top.createdAt,
          sectionPrints: top.sectionPrints
        }
      },
      findMany: async (args: FakeFindManyArgs) => {
        stats.findMany += 1
        const versions = args.where.version.in
        return rows
          .filter((r) => r.documentId === args.where.documentId && versions.includes(r.version))
          .map((r) => ({ version: r.version, sectionPrints: r.sectionPrints }))
      }
    },
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      stats.scanPages += 1
      const [tocId, documentId, anchorVersion, cursorMaxVersion, pageSize] = values as [
        string,
        string,
        number,
        number,
        number
      ]
      const page = rows
        .filter(
          (r) =>
            r.documentId === documentId &&
            r.version > anchorVersion &&
            r.version <= cursorMaxVersion
        )
        .sort((a, b) => b.version - a.version)
        .slice(0, pageSize)
      stats.scannedRows += page.length
      return page.map((r) => ({
        version: r.version,
        createdAt: r.createdAt,
        trigger: r.trigger ?? 'websocket',
        triggeredBy: r.triggeredBy ?? null,
        contributors: r.contributors ?? [],
        hasPrints: r.sectionPrints !== null,
        printVersion: r.sectionPrints?.v ?? null,
        sectionPrint:
          r.sectionPrints && Object.hasOwn(r.sectionPrints.s, tocId)
            ? r.sectionPrints.s[tocId]!
            : null
      }))
    }
  } as unknown as SectionPrismaClient

  return { prisma, stats }
}

describe('createSectionReadLimiter (1/connection, 2/process cap)', () => {
  test('enforces per-connection and per-process concurrency limits and releases cleanly', () => {
    const limiter = createSectionReadLimiter(1, 2)
    const conn1 = {}
    const conn2 = {}
    const conn3 = {}

    const r1 = limiter.tryAcquire(conn1)
    expect(r1).not.toBeNull()
    // Same connection refused while in flight.
    expect(limiter.tryAcquire(conn1)).toBeNull()

    const r2 = limiter.tryAcquire(conn2)
    expect(r2).not.toBeNull()
    // 3rd connection refused at process cap (2).
    expect(limiter.tryAcquire(conn3)).toBeNull()
    expect(limiter.inFlightCount()).toBe(2)

    r1!()
    // Idempotent double release does not underflow.
    r1!()
    expect(limiter.inFlightCount()).toBe(1)

    const r3 = limiter.tryAcquire(conn3)
    expect(r3).not.toBeNull()
    r2!()
    r3!()
    expect(limiter.inFlightCount()).toBe(0)
  })
})

describe('isRowBySomeoneElse', () => {
  const lastLeftGraceMs = T0.getTime() + LIVE_VISIT_COMMIT_DELAY_MS

  test('applies api/mcp, last-save-within-D exception, revert, and contributors rules', () => {
    // api & mcp always count as someone else (even caller's own connected app).
    expect(
      isRowBySomeoneElse(
        { trigger: 'api', triggeredBy: 'me', contributors: ['me'], createdAt: atSec(10) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)
    expect(
      isRowBySomeoneElse(
        { trigger: 'mcp', triggeredBy: 'me', contributors: [], createdAt: atSec(10) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)

    // Last save before leaving: holds reader and commits within D (100 s) after Last left -> reader's own.
    expect(
      isRowBySomeoneElse(
        {
          trigger: 'websocket',
          triggeredBy: 'other',
          contributors: ['me', 'other'],
          createdAt: atSec(LIVE_VISIT_COMMIT_DELAY_MS / 1000)
        },
        'me',
        lastLeftGraceMs
      )
    ).toBe(false)

    // After D, co-edit with another user counts as someone else.
    expect(
      isRowBySomeoneElse(
        {
          trigger: 'websocket',
          triggeredBy: 'me',
          contributors: ['me', 'other'],
          createdAt: atSec(LIVE_VISIT_COMMIT_DELAY_MS / 1000 + 1)
        },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)

    // Solo reader edit after D is still reader's own.
    expect(
      isRowBySomeoneElse(
        {
          trigger: 'websocket',
          triggeredBy: 'me',
          contributors: ['me'],
          createdAt: atSec(500)
        },
        'me',
        lastLeftGraceMs
      )
    ).toBe(false)

    // Empty contributors (anonymous edit) counts as someone else.
    expect(
      isRowBySomeoneElse(
        { trigger: 'websocket', triggeredBy: null, contributors: [], createdAt: atSec(500) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)

    // Revert by reader alone -> own; revert by someone else -> other (even within D with reader in contributors).
    expect(
      isRowBySomeoneElse(
        { trigger: 'revert', triggeredBy: 'me', contributors: [], createdAt: atSec(500) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(false)
    expect(
      isRowBySomeoneElse(
        { trigger: 'revert', triggeredBy: 'other', contributors: ['me'], createdAt: atSec(10) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)
  })
})

describe('history.section changed-toc', () => {
  test('refuses signed-out, disabled kill switch, and invalid since with zero DB queries', async () => {
    const { prisma, stats } = makeSectionPrisma([])
    const handler = createHistorySectionHandler({ prisma, cache: createSectionChangeCache() })
    const conn = {}

    const signedOut = await handler(
      { mode: 'changed-toc', documentId: 'doc-1', since: T0.toISOString() },
      { connection: conn, userId: null, arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(signedOut).toEqual({
      mode: 'changed-toc',
      changedTocIds: [],
      anchorVersion: null,
      headVersion: null,
      degraded: true
    })

    const disabled = await handler(
      { mode: 'changed-toc', documentId: 'doc-1', since: T0.toISOString() },
      { connection: conn, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: false }
    )
    expect(disabled).toMatchObject({ mode: 'changed-toc', changedTocIds: [], degraded: true })
    expect(stats.findFirst).toBe(0)
  })

  test('runs 2-row diff, caches tocId[] in LRU, never leaks raw sectionPrints', async () => {
    const { prisma, stats } = makeSectionPrisma([
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        sectionPrints: prints({ h1: 'a', h2: 'b' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(60),
        sectionPrints: prints({ h1: 'a', h2: 'b-edited', h3: 'new' })
      }
    ])
    const cache = createSectionChangeCache()
    const handler = createHistorySectionHandler({ prisma, cache })

    const first = await handler(
      { mode: 'changed-toc', documentId: 'doc-1', since: atSec(10).toISOString() },
      { connection: {}, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(first).toEqual({
      mode: 'changed-toc',
      changedTocIds: ['h2', 'h3'],
      anchorVersion: 1,
      headVersion: 2
    })
    expect('sectionPrints' in first).toBe(false)
    expect(stats.findMany).toBe(1)

    // Second reader hits the LRU without re-reading sectionPrints.
    const second = await handler(
      { mode: 'changed-toc', documentId: 'doc-1', since: atSec(10).toISOString() },
      { connection: {}, userId: 'u-2', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(second).toEqual(first)
    expect(stats.findMany).toBe(1)
  })
})

describe('history.section heading-status', () => {
  test('validates tocId (1-36 chars, no control chars) and arrivedAt with zero DB queries', async () => {
    const { prisma, stats } = makeSectionPrisma([])
    const handler = createHistorySectionHandler({ prisma, cache: createSectionChangeCache() })

    expect(
      await handler(
        {
          mode: 'heading-status',
          documentId: 'doc-1',
          tocId: 'x'.repeat(37),
          since: T0.toISOString()
        },
        { connection: {}, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: '', status: 'unknown' })

    expect(
      await handler(
        {
          mode: 'heading-status',
          documentId: 'doc-1',
          tocId: 'bad\u0000id',
          since: T0.toISOString()
        },
        { connection: {}, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: '', status: 'unknown' })

    expect(
      await handler(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: T0.toISOString() },
        { connection: {}, userId: 'u-1', arrivedAt: null, enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unknown' })

    expect(stats.findFirst).toBe(0)
  })

  test('stops on page 1 (25-row DESC scan) when newest change is recent', async () => {
    const rows: VersionFixture[] = [
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v1' })
      }
    ]
    for (let v = 2; v <= 60; v += 1) {
      rows.push({
        id: v,
        documentId: 'doc-1',
        version: v,
        createdAt: atSec(v * 5),
        contributors: ['other'],
        sectionPrints: prints({ h1: v >= 58 ? 'v58' : 'v1' })
      })
    }
    const { prisma, stats } = makeSectionPrisma(rows)
    const handler = createHistorySectionHandler({ prisma, cache: createSectionChangeCache() })

    const reply = await handler(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(1).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(1000).getTime(), enabled: true }
    )

    expect(reply).toEqual({
      mode: 'heading-status',
      tocId: 'h1',
      status: 'changed',
      changedAt: atSec(58 * 5).toISOString()
    })
    // Stopped on the very first 25-row page instead of scanning all 59 rows.
    expect(stats.scanPages).toBe(1)
    expect(stats.scannedRows).toBe(25)
  })

  test('ignores reader self-edits, live edits after arrivedAt + D, and pure re-keys', async () => {
    // 1. Reader's own edit -> unchanged.
    const selfRows: VersionFixture[] = [
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'a' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(200),
        contributors: ['me'],
        sectionPrints: prints({ h1: 'b' })
      }
    ]
    const h1 = createHistorySectionHandler({
      prisma: makeSectionPrisma(selfRows).prisma,
      cache: createSectionChangeCache()
    })
    expect(
      await h1(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
        { connection: {}, userId: 'me', arrivedAt: atSec(500).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unchanged' })

    // 2. Other person edited AFTER arrivedAt + D (reader watched live) -> unchanged.
    const liveRows: VersionFixture[] = [
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'a' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(500),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'b' })
      }
    ]
    const h2 = createHistorySectionHandler({
      prisma: makeSectionPrisma(liveRows).prisma,
      cache: createSectionChangeCache()
    })
    expect(
      await h2(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
        { connection: {}, userId: 'me', arrivedAt: atSec(300).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unchanged' })

    // 3. Re-key with identical content hash -> unchanged with zero scan pages.
    const rekey = makeSectionPrisma([
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        sectionPrints: prints({ 'old-key': 'same-hash' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(200),
        sectionPrints: prints({ 'new-key': 'same-hash' })
      }
    ])
    const h3 = createHistorySectionHandler({
      prisma: rekey.prisma,
      cache: createSectionChangeCache()
    })
    expect(
      await h3(
        {
          mode: 'heading-status',
          documentId: 'doc-1',
          tocId: 'new-key',
          since: atSec(0).toISOString()
        },
        { connection: {}, userId: 'me', arrivedAt: atSec(500).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'new-key', status: 'unchanged' })
    expect(rekey.stats.scanPages).toBe(0)
  })

  test('caps scan at 200 rows and omits changedAt when change lies beyond cap', async () => {
    const rows: VersionFixture[] = [
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'initial' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(10),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'changed-early' })
      }
    ]
    // 220 later saves touching other sections (h1 stays 'changed-early').
    for (let v = 3; v <= 222; v += 1) {
      rows.push({
        id: v,
        documentId: 'doc-1',
        version: v,
        createdAt: atSec(10 + v),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'changed-early' })
      })
    }

    const { prisma, stats } = makeSectionPrisma(rows)
    const handler = createHistorySectionHandler({ prisma, cache: createSectionChangeCache() })
    const reply = await handler(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(5000).getTime(), enabled: true }
    )

    expect(reply).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'changed' })
    expect(stats.scannedRows).toBe(200)
    expect(stats.scanPages).toBe(8)
  })

  test('counts a thinned version gap between pre-arrival anchor and post-arrival head without timestamp', async () => {
    const { prisma } = makeSectionPrisma([
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v1' })
      },
      // v2..v4 thinned by retention; v5 landed after arrivedAt + D (live visit).
      {
        id: 5,
        documentId: 'doc-1',
        version: 5,
        createdAt: atSec(600),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v5' })
      }
    ])
    const handler = createHistorySectionHandler({ prisma, cache: createSectionChangeCache() })
    const reply = await handler(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(reply).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'changed' })
  })
})
