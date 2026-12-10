import { describe, expect, test } from 'bun:test'
import { SECTION_PRINT_VERSION, type SectionPrints } from '@docs.plus/doc-diff'

import {
  createHistorySectionReader,
  createSectionChangeCache,
  createSectionReadLimiter,
  isRowBySomeoneElse,
  LIVE_VISIT_COMMIT_DELAY_MS,
  sectionChangeCacheKey,
  type SectionPrismaClient
} from '../historySection'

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

const makeSectionPrisma = (rows: VersionFixture[], options?: { throwOnQuery?: boolean }) => {
  const stats = { anchorHeadQueries: 0, scanPages: 0, scannedRows: 0, totalQueries: 0 }
  const sqls: string[] = []

  const prisma: SectionPrismaClient = {
    $queryRaw: (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?')
      sqls.push(sql)
      stats.totalQueries += 1
      if (options?.throwOnQuery) throw new Error('db unavailable')

      if (sql.includes('WITH head AS')) {
        stats.anchorHeadQueries += 1
        // Verify TIMESTAMP(3) index invariant: never cast to timestamptz.
        expect(sql).not.toContain('::timestamptz')

        const [docIdHead, docIdExact, sinceDate] = values as [string, string, Date]
        expect(docIdHead).toBe(docIdExact)
        const docRows = rows.filter((r) => r.documentId === docIdHead)
        if (docRows.length === 0) return []

        const head = [...docRows].sort((a, b) => b.version - a.version)[0]!
        const eligible = docRows
          .filter((r) => r.createdAt.getTime() <= sinceDate.getTime())
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version)
        const anchor =
          eligible[0] ??
          [...docRows].sort(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.version - b.version
          )[0]!

        const hasDiffWindow = anchor.version < head.version
        return [
          {
            headVersion: head.version,
            headCreatedAt: head.createdAt,
            headTrigger: head.trigger ?? 'websocket',
            headTriggeredBy: head.triggeredBy ?? null,
            headContributors: head.contributors ?? [],
            headPrints: hasDiffWindow ? head.sectionPrints : null,
            anchorVersion: anchor.version,
            anchorCreatedAt: anchor.createdAt,
            anchorPrints: hasDiffWindow ? anchor.sectionPrints : null
          }
        ]
      }

      stats.scanPages += 1
      expect(sql).toContain('jsonb_typeof(d."sectionPrints") = \'object\'')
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
    }) as SectionPrismaClient['$queryRaw']
  }

  return { prisma, stats, sqls }
}

describe('createSectionChangeCache', () => {
  test('enforces LRU capacity and TTL expiry', () => {
    let clock = 1_000
    const cache = createSectionChangeCache({ maxEntries: 2, ttlMs: 60_000, now: () => clock })

    cache.set(sectionChangeCacheKey('doc-a', 1, 2), 'doc-a', ['t1'])
    cache.set(sectionChangeCacheKey('doc-b', 1, 2), 'doc-b', ['t2'])
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toEqual(['t1'])

    cache.set(sectionChangeCacheKey('doc-c', 1, 2), 'doc-c', ['t3'])
    expect(cache.size()).toBe(2)
    expect(cache.get(sectionChangeCacheKey('doc-b', 1, 2))).toBeUndefined()
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toEqual(['t1'])

    clock += 60_001
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toBeUndefined()
  })

  test('evictDocument drops all entries for one document without touching others', () => {
    const cache = createSectionChangeCache()
    cache.set(sectionChangeCacheKey('doc-a', 1, 2), 'doc-a', ['h1'])
    cache.set(sectionChangeCacheKey('doc-a', 1, 3), 'doc-a', ['h1', 'h2'])
    cache.set(sectionChangeCacheKey('doc-b', 1, 2), 'doc-b', ['other'])

    const removed = cache.evictDocument('doc-a')
    expect(removed).toBe(2)
    expect(cache.get(sectionChangeCacheKey('doc-a', 1, 2))).toBeUndefined()
    expect(cache.get(sectionChangeCacheKey('doc-b', 1, 2))).toEqual(['other'])
  })
})

describe('createSectionReadLimiter (1/connection, 2/process cap)', () => {
  test('enforces per-connection and per-process concurrency limits and releases cleanly', () => {
    const limiter = createSectionReadLimiter(1, 2)
    const conn1 = {}
    const conn2 = {}
    const conn3 = {}

    const r1 = limiter.tryAcquire(conn1)
    expect(r1).not.toBeNull()
    expect(limiter.tryAcquire(conn1)).toBeNull()

    const r2 = limiter.tryAcquire(conn2)
    expect(r2).not.toBeNull()
    expect(limiter.tryAcquire(conn3)).toBeNull()
    expect(limiter.inFlightCount()).toBe(2)

    r1!()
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

    expect(
      isRowBySomeoneElse(
        { trigger: 'websocket', triggeredBy: null, contributors: [], createdAt: atSec(500) },
        'me',
        lastLeftGraceMs
      )
    ).toBe(true)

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

describe('history.section changed-toc (1-RTT MVCC CTE)', () => {
  test('refuses signed-out, disabled kill switch, and invalid since with zero DB queries', async () => {
    const { prisma, stats } = makeSectionPrisma([])
    const reader = createHistorySectionReader({ prisma })
    const conn = {}

    const signedOut = await reader.handle(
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

    const disabled = await reader.handle(
      { mode: 'changed-toc', documentId: 'doc-1', since: T0.toISOString() },
      { connection: conn, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: false }
    )
    expect(disabled).toMatchObject({ mode: 'changed-toc', changedTocIds: [], degraded: true })
    expect(stats.totalQueries).toBe(0)
  })

  test('runs exactly 1 $queryRaw on both cache miss and cache hit, caches tocId[], and never leaks sectionPrints', async () => {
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
    const reader = createHistorySectionReader({ prisma, cache })

    const first = await reader.handle(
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
    expect(stats.totalQueries).toBe(1)
    expect(stats.anchorHeadQueries).toBe(1)
    expect(cache.get(sectionChangeCacheKey('doc-1', 1, 2))).toEqual(['h2', 'h3'])

    // Second reader hits the LRU cache on the same 1-RTT CTE lookup.
    const second = await reader.handle(
      { mode: 'changed-toc', documentId: 'doc-1', since: atSec(10).toISOString() },
      { connection: {}, userId: 'u-2', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(second).toEqual(first)
    expect(stats.totalQueries).toBe(2)
    expect(stats.scanPages).toBe(0)

    expect(reader.evictDocument('doc-1')).toBe(1)
    expect(cache.get(sectionChangeCacheKey('doc-1', 1, 2))).toBeUndefined()
  })

  test('degrades safely without throwing on database error', async () => {
    const { prisma } = makeSectionPrisma([], { throwOnQuery: true })
    const reader = createHistorySectionReader({ prisma })
    const reply = await reader.handle(
      { mode: 'changed-toc', documentId: 'doc-1', since: T0.toISOString() },
      { connection: {}, userId: 'u-1', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(reply).toEqual({
      mode: 'changed-toc',
      changedTocIds: [],
      anchorVersion: null,
      headVersion: null,
      degraded: true
    })
  })
})

describe('history.section heading-status (head-seeded 1-RTT + bounded DESC scan)', () => {
  test('validates tocId (1-36 chars, no control chars) and arrivedAt with zero DB queries', async () => {
    const { prisma, stats } = makeSectionPrisma([])
    const reader = createHistorySectionReader({ prisma })

    expect(
      await reader.handle(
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
      await reader.handle(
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
      await reader.handle(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: T0.toISOString() },
        { connection: {}, userId: 'u-1', arrivedAt: null, enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unknown' })

    expect(stats.totalQueries).toBe(0)
  })

  test('performs 0 fetchPageDesc scan queries (1 RTT total) when head.version === anchor.version + 1', async () => {
    const { prisma, stats } = makeSectionPrisma([
      {
        id: 1,
        documentId: 'doc-1',
        version: 1,
        createdAt: atSec(0),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v1' })
      },
      {
        id: 2,
        documentId: 'doc-1',
        version: 2,
        createdAt: atSec(60),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v2' })
      }
    ])
    const reader = createHistorySectionReader({ prisma })
    const reply = await reader.handle(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(10).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(reply).toEqual({
      mode: 'heading-status',
      tocId: 'h1',
      status: 'changed',
      changedAt: atSec(60).toISOString()
    })
    expect(stats.anchorHeadQueries).toBe(1)
    expect(stats.scanPages).toBe(0)
    expect(stats.totalQueries).toBe(1)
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
    const reader = createHistorySectionReader({ prisma })

    const reply = await reader.handle(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(1).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(1000).getTime(), enabled: true }
    )

    expect(reply).toEqual({
      mode: 'heading-status',
      tocId: 'h1',
      status: 'changed',
      changedAt: atSec(58 * 5).toISOString()
    })
    expect(stats.scanPages).toBe(1)
    expect(stats.scannedRows).toBe(25)
  })

  test('ignores reader self-edits, live edits after arrivedAt + D, and pure re-keys with 0 scan queries', async () => {
    // 1. Reader's own edit (head === anchor + 1) -> unchanged, 0 scan pages.
    const selfFixture = makeSectionPrisma([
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
    ])
    expect(
      await createHistorySectionReader({ prisma: selfFixture.prisma }).handle(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
        { connection: {}, userId: 'me', arrivedAt: atSec(500).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unchanged' })
    expect(selfFixture.stats.scanPages).toBe(0)

    // 2. Other person edited AFTER arrivedAt + D (reader watched live) -> unchanged, 0 scan pages.
    const liveFixture = makeSectionPrisma([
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
    ])
    expect(
      await createHistorySectionReader({ prisma: liveFixture.prisma }).handle(
        { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
        { connection: {}, userId: 'me', arrivedAt: atSec(300).getTime(), enabled: true }
      )
    ).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'unchanged' })
    expect(liveFixture.stats.scanPages).toBe(0)

    // 3. Re-key with identical content hash -> unchanged with 0 scan pages.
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
    expect(
      await createHistorySectionReader({ prisma: rekey.prisma }).handle(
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
    const reader = createHistorySectionReader({ prisma })
    const reply = await reader.handle(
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
      {
        id: 5,
        documentId: 'doc-1',
        version: 5,
        createdAt: atSec(600),
        contributors: ['other'],
        sectionPrints: prints({ h1: 'v5' })
      }
    ])
    const reader = createHistorySectionReader({ prisma })
    const reply = await reader.handle(
      { mode: 'heading-status', documentId: 'doc-1', tocId: 'h1', since: atSec(0).toISOString() },
      { connection: {}, userId: 'me', arrivedAt: atSec(300).getTime(), enabled: true }
    )
    expect(reply).toEqual({ mode: 'heading-status', tocId: 'h1', status: 'changed' })
  })
})
