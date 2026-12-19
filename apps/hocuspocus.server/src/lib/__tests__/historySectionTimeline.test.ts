import {
  isRekeyedSectionPrint,
  PREAMBLE_SECTION_KEY,
  SECTION_PRINT_VERSION,
  type SectionPrints
} from '@docs.plus/doc-diff'
import type { Document } from '@hocuspocus/server'
import { describe, expect, test } from 'bun:test'

import {
  createSectionTimelineCooldown,
  dispatchHistorySectionStateless,
  HISTORY_FAILED,
  SECTION_TIMELINE_COOLDOWN_ANON_MS,
  SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS,
  SECTION_TYPE
} from '../../modules/ws-protocol'
import type { VersionTrigger } from '../../types/versionTrigger'
import { handleDocumentAccessEvent, isConnectionEvicted, isRoomSealed } from '../accessRealtime'
import {
  createHistorySectionReader,
  createSectionChangeCache,
  createSectionTimelineCache,
  evaluateSectionTimeline,
  type HistorySectionTimelineReply,
  sectionChangeCacheKey,
  sectionFallbackReply,
  type SectionPrismaClient,
  sectionTimelineCacheKey,
  type SectionTimelineScanRow
} from '../historySection'
import type { ProfileLite } from '../profiles'

interface TimelineRowFixture {
  documentId: string
  version: number
  createdAt: Date
  commitMessage?: string | null
  trigger?: VersionTrigger | null
  triggeredBy?: string | null
  viaApp?: string | null
  contributors?: string[]
  /** Supports valid `SectionPrints`, `null`, or arbitrary malformed JSONB for guard tests. */
  sectionPrints: unknown
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Mirrors the guarded Postgres `jsonb_to_record` + `jsonb_typeof` extraction semantics. */
const extractGuardedPrint = (raw: unknown, tocId: string) => {
  const hasPrints = raw !== null && raw !== undefined
  if (!isPlainObject(raw)) {
    return { hasPrints, printVersion: null, sectionPrint: null, hasTocKey: false }
  }
  const v = typeof raw.v === 'string' && raw.v.length > 0 ? raw.v : null
  const s = isPlainObject(raw.s) ? raw.s : null
  const printVersion = v !== null && s !== null ? v : null
  const hasTocKey = s !== null && Object.hasOwn(s, tocId)
  const rawVal = hasTocKey ? s[tocId] : undefined
  const sectionPrint = typeof rawVal === 'string' && rawVal.length > 0 ? rawVal : null
  return { hasPrints, printVersion, sectionPrint, hasTocKey }
}

const T0 = new Date('2026-12-01T10:00:00.000Z')
const atSec = (sec: number) => new Date(T0.getTime() + sec * 1000)

const prints = (s: Record<string, string>, v = SECTION_PRINT_VERSION): SectionPrints => ({ v, s })

const makeScanRow = (
  version: number,
  sec: number,
  sectionPrint: string | null,
  overrides: Partial<SectionTimelineScanRow> = {}
): SectionTimelineScanRow => ({
  version,
  createdAt: atSec(sec),
  commitMessage: null,
  trigger: 'websocket',
  triggeredBy: `u-${version}`,
  contributors: [`u-${version}`],
  hasPrints: true,
  printVersion: SECTION_PRINT_VERSION,
  sectionPrint,
  ...overrides
})

const makeProfile = (id: string): ProfileLite => ({
  id,
  username: `user_${id}`,
  avatar_url: null,
  avatar_updated_at: null,
  full_name: `Full ${id}`,
  display_name: `Display ${id}`
})

const makeTimelinePrisma = (
  rows: TimelineRowFixture[],
  options?: {
    throwOnQuery?: boolean
    delayMs?: number
    onTimelineQuery?: () => Promise<void>
    onChangedTocQuery?: () => Promise<void>
  }
) => {
  const stats = {
    timelineQueries: 0,
    anchorFallbackQueries: 0,
    rekeyQueries: 0,
    changedTocQueries: 0,
    totalQueries: 0
  }
  const sqls: string[] = []

  const prisma: SectionPrismaClient = {
    $queryRaw: (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?')
      sqls.push(sql)
      stats.totalQueries += 1
      if (options?.throwOnQuery) throw new Error('db unavailable')
      if (options?.delayMs) await Bun.sleep(options.delayMs)

      // 1. Birth re-key check (`jsonb_each_text`)
      if (sql.includes('AS rekeyed')) {
        stats.rekeyQueries += 1
        expect(sql).not.toContain('Documents.data')
        const [upperVersion, documentId, lowerVersion, preambleKey, upperPrint] = values as [
          number,
          string,
          number,
          string,
          string
        ]
        expect(preambleKey).toBe(PREAMBLE_SECTION_KEY)
        const lower = rows.find((r) => r.documentId === documentId && r.version === lowerVersion)
        const upper = rows.find((r) => r.documentId === documentId && r.version === upperVersion)
        if (!isPlainObject(lower?.sectionPrints) || !isPlainObject(upper?.sectionPrints)) {
          return [{ rekeyed: false }]
        }
        const rekeyed = isRekeyedSectionPrint(
          upperPrint,
          lower.sectionPrints as unknown as SectionPrints,
          upper.sectionPrints as unknown as SectionPrints
        )
        return [{ rekeyed }]
      }

      // 2. Single-row Anchor fallback (`readAnchorPrint`)
      if (sql.includes('WITH anchor_exact AS')) {
        stats.anchorFallbackQueries += 1
        expect(sql).not.toContain('::timestamptz')
        expect(sql).not.toContain('hasTocKey')
        expect(sql).toContain('AS sec ON true')
        const [docIdExact, sinceDate, _docIdOldest, tocId] = values as [
          string,
          Date,
          string,
          string
        ]
        const docRows = rows.filter((r) => r.documentId === docIdExact)
        if (docRows.length === 0) return []
        const exact = docRows
          .filter((r) => r.createdAt.getTime() <= sinceDate.getTime())
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version)[0]
        const anchor =
          exact ??
          [...docRows].sort(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.version - b.version
          )[0]!
        const extracted = extractGuardedPrint(anchor.sectionPrints, tocId)
        return [
          {
            version: anchor.version,
            createdAt: anchor.createdAt,
            hasPrints: extracted.hasPrints,
            printVersion: extracted.printVersion,
            sectionPrint: extracted.sectionPrint
          }
        ]
      }

      // 3. `changed-toc` / `heading-status` 1-RTT CTE (`WITH head AS (` — not MATERIALIZED)
      if (sql.includes('WITH head AS (')) {
        stats.changedTocQueries += 1
        if (options?.onChangedTocQuery) await options.onChangedTocQuery()
        const [docIdHead, _docIdExact, sinceDate] = values as [string, string, Date]
        const docRows = rows.filter((r) => r.documentId === docIdHead)
        if (docRows.length === 0) return []
        const head = [...docRows].sort((a, b) => b.version - a.version)[0]!
        const exact = docRows
          .filter((r) => r.createdAt.getTime() <= sinceDate.getTime())
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.version - a.version)[0]
        const anchor =
          exact ??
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

      // 4. `section-timeline` Page 2 (`WITH head AS MATERIALIZED`)
      if (sql.includes('WITH head AS MATERIALIZED')) {
        stats.timelineQueries += 1
        expect(sql).not.toContain('d.data')
        expect(sql).toContain('jsonb_typeof(d."sectionPrints") = \'object\'')
        expect(sql).toContain('AS sec ON true')
        const [docIdHead, tocId, documentId, beforeVersion, limit] = values as [
          string,
          string,
          string,
          number,
          number
        ]
        expect(docIdHead).toBe(documentId)
        // Snapshot rows before any async delay to mirror Postgres MVCC snapshot isolation.
        const docRows = rows
          .filter((r) => r.documentId === documentId)
          .sort((a, b) => b.version - a.version)
        const head = docRows[0] ?? null
        const headExtracted = head ? extractGuardedPrint(head.sectionPrints, tocId) : null
        const page = docRows.filter((r) => r.version < beforeVersion).slice(0, limit)
        if (options?.onTimelineQuery) await options.onTimelineQuery()
        return page.map((r) => {
          const extracted = extractGuardedPrint(r.sectionPrints, tocId)
          return {
            version: r.version,
            createdAt: r.createdAt,
            commitMessage: r.commitMessage ?? null,
            trigger: r.trigger ?? 'websocket',
            triggeredBy: r.triggeredBy ?? null,
            viaApp: r.viaApp ?? null,
            contributors: r.contributors ?? [],
            hasPrints: extracted.hasPrints,
            printVersion: extracted.printVersion,
            sectionPrint: extracted.sectionPrint,
            hasTocKey: extracted.hasTocKey,
            headVersion: head?.version ?? null,
            headHasPrints: headExtracted?.hasPrints ?? null,
            headPrintVersion: headExtracted?.printVersion ?? null
          }
        })
      }

      // 5. `section-timeline` Page 1 (`jsonb_to_record` guarded)
      stats.timelineQueries += 1
      expect(sql).not.toContain('d.data')
      expect(sql).toContain('jsonb_typeof(d."sectionPrints") = \'object\'')
      expect(sql).toContain('AS sec ON true')
      const [tocId, documentId, limit] = values as [string, string, number]
      // Snapshot rows before any async delay to mirror Postgres MVCC snapshot isolation.
      const page = rows
        .filter((r) => r.documentId === documentId)
        .sort((a, b) => b.version - a.version)
        .slice(0, limit)
      if (options?.onTimelineQuery) await options.onTimelineQuery()
      return page.map((r) => {
        const extracted = extractGuardedPrint(r.sectionPrints, tocId)
        return {
          version: r.version,
          createdAt: r.createdAt,
          commitMessage: r.commitMessage ?? null,
          trigger: r.trigger ?? 'websocket',
          triggeredBy: r.triggeredBy ?? null,
          viaApp: r.viaApp ?? null,
          contributors: r.contributors ?? [],
          hasPrints: extracted.hasPrints,
          printVersion: extracted.printVersion,
          sectionPrint: extracted.sectionPrint,
          hasTocKey: extracted.hasTocKey
        }
      })
    }) as SectionPrismaClient['$queryRaw']
  }

  return { prisma, stats, sqls }
}

describe('evaluateSectionTimeline (pure walk transitions)', () => {
  test('classifies edited, added, removed, gap, and equal-across-NULL transitions accurately', async () => {
    // DESC order: v8 -> v1
    const rows: SectionTimelineScanRow[] = [
      makeScanRow(8, 80, null, { commitMessage: 'Removed section' }), // v7('p7') -> v8(null): removed
      makeScanRow(7, 70, 'p7'), // v6('p5') -> v7('p7'): edited
      makeScanRow(6, 60, 'p5'), // v4('p5') --[v5 NULL]--> v6('p5'): unchanged across isolated NULL!
      makeScanRow(5, 50, null, { hasPrints: false, printVersion: null }), // isolated NULL
      makeScanRow(4, 40, 'p5'), // v2('p2') --[v3 NULL]--> v4('p5'): gap!
      makeScanRow(3, 30, null, { hasPrints: false, printVersion: null }), // isolated NULL
      makeScanRow(2, 20, 'p2', { commitMessage: 'Added section' }), // v1(null) -> v2('p2'): added
      makeScanRow(1, 10, null)
    ]

    const reply = await evaluateSectionTimeline({
      tocId: 'h1',
      rows
    })

    expect(reply.coverage).toBe('complete')
    expect(reply.headVersion).toBe(8)
    expect(reply.oldestTrackedVersion).toBe(1)
    expect(reply.hasMoreOlder).toBe(false)
    expect(reply.nextBeforeVersion).toBeNull()
    expect(reply.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [8, 7, 'removed'],
      [7, 6, 'edited'],
      [4, 2, 'gap'],
      [2, 1, 'added']
    ])
    expect(reply.entries[0]?.commitMessage).toBe('Removed section')
    expect(reply.entries[3]?.commitMessage).toBe('Added section')
  })

  test('returns unprinted when Head has sectionPrints IS NULL', async () => {
    const reply = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: [
        makeScanRow(5, 50, null, { hasPrints: false, printVersion: null }),
        makeScanRow(4, 40, 'p4')
      ]
    })

    expect(reply).toEqual({
      mode: 'section-timeline',
      tocId: 'h1',
      headVersion: 5,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      suggestedCompare: { baseVersion: null, targetVersion: 5, reason: 'none' }
    })
  })

  test('stops cleanly at trailing NULL tail (partial-unprinted) and format mismatch (format-mismatch)', async () => {
    const partial = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: [
        makeScanRow(5, 50, 'p5'),
        makeScanRow(4, 40, 'p4'),
        makeScanRow(3, 30, null, { hasPrints: false, printVersion: null }),
        makeScanRow(1, 10, null, { hasPrints: false, printVersion: null })
      ],
      pageSize: 3
    })

    expect(partial.coverage).toBe('partial-unprinted')
    expect(partial.oldestTrackedVersion).toBe(4)
    expect(partial.hasMoreOlder).toBe(false)
    expect(partial.nextBeforeVersion).toBeNull()
    expect(partial.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [5, 4, 'edited']
    ])

    const mismatch = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: [
        makeScanRow(5, 50, 'p5'),
        makeScanRow(4, 40, null, { hasPrints: false, printVersion: null }),
        makeScanRow(3, 30, 'p3', { printVersion: '0:legacy' }),
        makeScanRow(2, 20, 'p2')
      ],
      pageSize: 3
    })

    expect(mismatch.coverage).toBe('format-mismatch')
    expect(mismatch.oldestTrackedVersion).toBe(5)
    expect(mismatch.hasMoreOlder).toBe(false)
    expect(mismatch.nextBeforeVersion).toBeNull()
    expect(mismatch.entries).toEqual([])
  })

  test('defers an isolated NULL at rows[pageSize] to page 2 (strict forward progress) and terminates on an all-NULL tail', async () => {
    // 1. Isolated NULL sitting right at rows[pageSize] (index 3 when pageSize=3): v4 is NULL, v3 is printed.
    const isolatedAtBoundary: SectionTimelineScanRow[] = [
      makeScanRow(7, 70, 'p7'),
      makeScanRow(6, 60, 'p6'),
      makeScanRow(5, 50, 'p5'),
      makeScanRow(4, 40, null, { hasPrints: false, printVersion: null }),
      makeScanRow(3, 30, 'p3'),
      makeScanRow(2, 20, 'p2'),
      makeScanRow(1, 10, 'p1')
    ]

    const p1 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: isolatedAtBoundary.slice(0, 4),
      pageSize: 3
    })
    expect(p1.coverage).toBe('complete')
    expect(p1.hasMoreOlder).toBe(true)
    expect(p1.nextBeforeVersion).toBe(6) // upperPrinted (v5) + 1 so page 2 starts at v5!
    expect(p1.oldestTrackedVersion).toBe(5)
    expect(p1.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [7, 6, 'edited'],
      [6, 5, 'edited']
    ])

    const p2Rows = isolatedAtBoundary.filter((r) => r.version < p1.nextBeforeVersion!).slice(0, 4)
    const p2 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: p2Rows,
      beforeVersion: p1.nextBeforeVersion!,
      headVersion: 7,
      expectedPrintVersion: SECTION_PRINT_VERSION,
      pageSize: 3
    })
    expect(p2.coverage).toBe('complete')
    expect(p2.hasMoreOlder).toBe(true)
    expect(p2.nextBeforeVersion).toBe(3)
    expect(p2.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [5, 3, 'gap'],
      [3, 2, 'edited']
    ])

    const p3Rows = isolatedAtBoundary.filter((r) => r.version < p2.nextBeforeVersion!).slice(0, 4)
    const p3 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: p3Rows,
      beforeVersion: p2.nextBeforeVersion!,
      headVersion: 7,
      expectedPrintVersion: SECTION_PRINT_VERSION,
      pageSize: 3
    })
    expect(p3.coverage).toBe('complete')
    expect(p3.hasMoreOlder).toBe(false)
    expect(p3.nextBeforeVersion).toBeNull()
    expect(p3.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [2, 1, 'edited']
    ])

    // 2. All-NULL pre-deploy tail below v5: page 1 defers, page 2 starts at v5 with only NULLs below -> stops cleanly!
    const nullTail: SectionTimelineScanRow[] = [
      makeScanRow(7, 70, 'p7'),
      makeScanRow(6, 60, 'p6'),
      makeScanRow(5, 50, 'p5'),
      makeScanRow(4, 40, null, { hasPrints: false, printVersion: null }),
      makeScanRow(3, 30, null, { hasPrints: false, printVersion: null }),
      makeScanRow(2, 20, null, { hasPrints: false, printVersion: null }),
      makeScanRow(1, 10, null, { hasPrints: false, printVersion: null })
    ]
    const tailP1 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: nullTail.slice(0, 4),
      pageSize: 3
    })
    expect(tailP1.hasMoreOlder).toBe(true)
    expect(tailP1.nextBeforeVersion).toBe(6)

    const tailP2 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: nullTail.filter((r) => r.version < tailP1.nextBeforeVersion!).slice(0, 4),
      beforeVersion: tailP1.nextBeforeVersion!,
      headVersion: 7,
      expectedPrintVersion: SECTION_PRINT_VERSION,
      pageSize: 3
    })
    expect(tailP2.coverage).toBe('partial-unprinted')
    expect(tailP2.oldestTrackedVersion).toBe(5)
    expect(tailP2.hasMoreOlder).toBe(false)
    expect(tailP2.nextBeforeVersion).toBeNull()
    expect(tailP2.entries).toEqual([])
  })

  test('paginates across exact page boundaries (LIMIT pageSize + 1) with zero missed and zero duplicated entries', async () => {
    // 10 versions (v10..v1) where EVERY adjacent pair edits h1, plus an isolated NULL at v5
    // sitting right on page 2's boundary (`pageSize = 3`, fetching 4 rows per page)!
    const allRows: SectionTimelineScanRow[] = [
      makeScanRow(10, 100, 'p10'),
      makeScanRow(9, 90, 'p9'),
      makeScanRow(8, 80, 'p8'),
      makeScanRow(7, 70, 'p7'),
      makeScanRow(6, 60, 'p6'),
      makeScanRow(5, 50, null, { hasPrints: false, printVersion: null }),
      makeScanRow(4, 40, 'p4'),
      makeScanRow(3, 30, 'p3'),
      makeScanRow(2, 20, 'p2'),
      makeScanRow(1, 10, 'p1')
    ]

    // Baseline single-pass over all 10 rows
    const full = await evaluateSectionTimeline({ tocId: 'h1', rows: allRows, pageSize: 20 })
    const expectedPairs: Array<[number, number | null, string]> = full.entries.map((e) => [
      e.version,
      e.beforeVersion,
      e.changeKind
    ])

    // Multi-page traversal with pageSize = 3 (LIMIT 4)
    const collected: Array<[number, number | null, string]> = []
    let beforeVersion: number | undefined
    let pages = 0

    while (pages < 10) {
      pages += 1
      const pageRows = allRows
        .filter((r) => (beforeVersion === undefined ? true : r.version < beforeVersion))
        .slice(0, 4)
      const page = await evaluateSectionTimeline({
        tocId: 'h1',
        rows: pageRows,
        beforeVersion,
        headVersion: 10,
        expectedPrintVersion: SECTION_PRINT_VERSION,
        pageSize: 3
      })
      for (const entry of page.entries) {
        collected.push([entry.version, entry.beforeVersion, entry.changeKind])
      }
      if (pages > 1) expect(page.suggestedCompare).toBeUndefined()
      if (!page.hasMoreOlder) {
        expect(page.nextBeforeVersion).toBeNull()
        break
      }
      expect(page.nextBeforeVersion).not.toBeNull()
      beforeVersion = page.nextBeforeVersion!
    }

    expect(pages).toBe(3)
    expect(collected).toEqual(expectedPairs)
    expect(collected).toEqual([
      [10, 9, 'edited'],
      [9, 8, 'edited'],
      [8, 7, 'edited'],
      [7, 6, 'edited'],
      [6, 4, 'gap'],
      [4, 3, 'edited'],
      [3, 2, 'edited'],
      [2, 1, 'edited']
    ])
  })

  test('birth re-key check executes <= 1 time, suppresses false added & since-changed on re-key, and keeps copied sections', async () => {
    // 1. Multiple `added` entries + `since` birth -> strictly <= 1 callback invocation.
    let checks = 0
    const rekeyedReply = await evaluateSectionTimeline({
      tocId: 'new-id',
      rows: [
        makeScanRow(5, 50, 'hash-same'), // v4(null) -> v5('hash-same'): newer added
        makeScanRow(4, 40, null), // v3('hash-old') -> v4(null): removed
        makeScanRow(3, 30, 'hash-old'), // v2(null) -> v3('hash-old'): oldest added
        makeScanRow(2, 20, null),
        makeScanRow(1, 10, null)
      ],
      sinceMs: atSec(15).getTime(),
      isBirthRekeyed: async () => {
        checks += 1
        return true
      }
    })
    expect(checks).toBe(1)
    // Oldest birth (v3) is suppressed, newer re-add (v5) remains, and since-changed stays true
    // because anchor (v1) predates birth and headPrint differs from birthPrint.
    expect(rekeyedReply.entries.map((e) => [e.version, e.changeKind])).toEqual([
      [5, 'added'],
      [4, 'removed']
    ])

    // 2. Exact same pair (v1 -> v2, anchor=v1, head=v2): 1 shared check suppresses BOTH added & since-changed.
    let exactChecks = 0
    let exactUnverified = false
    const exactRekey = await evaluateSectionTimeline({
      tocId: 'new-id',
      rows: [makeScanRow(2, 20, 'hash-x'), makeScanRow(1, 10, null)],
      sinceMs: atSec(10).getTime(),
      onOldestBirthUnverified: () => {
        exactUnverified = true
      },
      isBirthRekeyed: async ({ lowerVersion, upperVersion, upperPrint }) => {
        exactChecks += 1
        expect({ lowerVersion, upperVersion, upperPrint }).toEqual({
          lowerVersion: 1,
          upperVersion: 2,
          upperPrint: 'hash-x'
        })
        return true
      }
    })
    expect(exactChecks).toBe(1)
    expect(exactUnverified).toBe(false)
    expect(exactRekey.entries).toEqual([])
    expect(exactRekey.suggestedCompare).toEqual({
      baseVersion: null,
      targetVersion: 2,
      reason: 'none'
    })

    // 3. Distinct pair (anchor=v1, birth=v2->v3, head=v4): anchor->head check MUST NOT splice v3 from entries
    //    and MUST trigger onOldestBirthUnverified so caller does not poison shared cache.
    let distinctChecks = 0
    let distinctUnverified = false
    const distinctRekey = await evaluateSectionTimeline({
      tocId: 'new-id',
      rows: [
        makeScanRow(4, 40, 'hash-x'),
        makeScanRow(3, 30, 'hash-x'),
        makeScanRow(2, 20, null),
        makeScanRow(1, 10, null)
      ],
      sinceMs: atSec(10).getTime(),
      onOldestBirthUnverified: () => {
        distinctUnverified = true
      },
      isBirthRekeyed: async ({ lowerVersion, upperVersion }) => {
        distinctChecks += 1
        expect({ lowerVersion, upperVersion }).toEqual({ lowerVersion: 1, upperVersion: 4 })
        return true
      }
    })
    expect(distinctChecks).toBe(1)
    expect(distinctUnverified).toBe(true)
    expect(distinctRekey.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [3, 2, 'added']
    ])
    // Priority 1 (`since-changed`) is suppressed by the anchor->head re-key check, so
    // suggestedCompare falls through cleanly to Priority 2 (`last-section-edit` at v3).
    expect(distinctRekey.suggestedCompare).toEqual({
      baseVersion: 2,
      targetVersion: 4,
      reason: 'last-section-edit',
      lastEditVersion: 3,
      lastEditAt: atSec(30).toISOString()
    })
  })

  test('computes 3-tier suggestedCompare with targetVersion === headVersion and zero lastEditContributors', async () => {
    const rows: SectionTimelineScanRow[] = [
      makeScanRow(10, 100, 'p6'),
      makeScanRow(9, 90, 'p6'),
      makeScanRow(6, 60, 'p6', { contributors: ['u-a', 'u-b'] }),
      makeScanRow(5, 50, 'p5')
    ]

    // Tier 1: since-changed (anchor v5 < head v10, print differs)
    const tier1 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows,
      sinceMs: atSec(55).getTime()
    })
    expect(tier1.suggestedCompare).toEqual({
      baseVersion: 5,
      targetVersion: 10,
      reason: 'since-changed'
    })
    expect('lastEditContributors' in tier1.suggestedCompare!).toBe(false)

    // Tier 2: last-section-edit (since at v9 where print === headPrint, falls back to edit at v6,
    // targetVersion MUST stay headVersion = 10, never lastEditVersion = 6!)
    const tier2 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows,
      sinceMs: atSec(95).getTime()
    })
    expect(tier2.suggestedCompare).toEqual({
      baseVersion: 5,
      targetVersion: 10,
      reason: 'last-section-edit',
      lastEditVersion: 6,
      lastEditAt: atSec(60).toISOString()
    })
    expect('lastEditContributors' in tier2.suggestedCompare!).toBe(false)

    // Tier 3: none (no edits)
    const tier3 = await evaluateSectionTimeline({
      tocId: 'h1',
      rows: [makeScanRow(3, 30, 'same'), makeScanRow(2, 20, 'same'), makeScanRow(1, 10, 'same')]
    })
    expect(tier3.suggestedCompare).toEqual({
      baseVersion: null,
      targetVersion: 3,
      reason: 'none'
    })
  })

  test('sectionFallbackReply returns degradedTimelineReply for section-timeline', () => {
    expect(sectionFallbackReply('section-timeline', 'h1')).toEqual({
      mode: 'section-timeline',
      tocId: 'h1',
      headVersion: null,
      entries: [],
      hasMoreOlder: false,
      nextBeforeVersion: null,
      coverage: 'unprinted',
      oldestTrackedVersion: null,
      profiles: {},
      degraded: true
    })
    expect(sectionFallbackReply('section-timeline', 'bad\u0000id')).toMatchObject({
      mode: 'section-timeline',
      tocId: '',
      degraded: true
    })
  })
})

describe('createHistorySectionReader (section-timeline SQL, cache, limiter, profiles)', () => {
  test('resolves Anchor(since) in 0 extra queries inside window and 1-row fallback only past 101 rows', async () => {
    const rows: TimelineRowFixture[] = []
    for (let v = 1; v <= 105; v += 1) {
      rows.push({
        documentId: 'doc-big',
        version: v,
        createdAt: atSec(v * 10),
        triggeredBy: `u-${v}`,
        contributors: [`u-${v}`],
        sectionPrints: prints({ h1: v >= 100 ? 'v100' : v >= 10 ? 'v10' : 'v1' })
      })
    }

    const { prisma, stats } = makeTimelinePrisma(rows)
    const profileRequests: string[][] = []
    const reader = createHistorySectionReader({
      prisma,
      resolveProfiles: async (ids) => {
        profileRequests.push(ids)
        return Object.fromEntries(ids.map((id) => [id, makeProfile(id)]))
      }
    })

    // 1. `since` inside the 101-row window (v5..v105) -> 1 query total (0 anchor fallback queries!)
    //    Also verifies profiles ONLY requested for emitted entries (v100 and v10), NOT all 101 rows!
    const inWindow = (await reader.handle(
      {
        mode: 'section-timeline',
        documentId: 'doc-big',
        tocId: 'h1',
        since: atSec(50 * 10).toISOString()
      },
      { connection: {}, userId: 'u-viewer', arrivedAt: atSec(2000).getTime(), enabled: false }
    )) as HistorySectionTimelineReply

    expect(inWindow.headVersion).toBe(105)
    expect(inWindow.hasMoreOlder).toBe(true)
    expect(inWindow.nextBeforeVersion).toBe(6) // rows[99].version so Page 2 starts at v5 (rows[100])
    expect(inWindow.entries.map((e) => [e.version, e.beforeVersion])).toEqual([
      [100, 99],
      [10, 9]
    ])
    expect(inWindow.suggestedCompare).toEqual({
      baseVersion: 50,
      targetVersion: 105,
      reason: 'since-changed'
    })
    expect(stats.timelineQueries).toBe(1)
    expect(stats.anchorFallbackQueries).toBe(0)
    expect(profileRequests).toEqual([['u-100', 'u-10']])
    expect(Object.keys(inWindow.profiles).sort()).toEqual(['u-10', 'u-100'])

    // 2. Cache hit for visitor (no `since`): 0 DB queries and NO cross-user `since` leak!
    const visitorHit = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-big', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply

    expect(stats.totalQueries).toBe(1)
    expect(visitorHit.suggestedCompare).toEqual({
      baseVersion: 99,
      targetVersion: 105,
      reason: 'last-section-edit',
      lastEditVersion: 100,
      lastEditAt: atSec(1000).toISOString()
    })

    // 3. Cache hit with `since` OLDER than the 101-row window (v2): skips 101-row scan,
    //    issues ONLY 1 single-row anchor fallback query!
    const oldSinceHit = (await reader.handle(
      {
        mode: 'section-timeline',
        documentId: 'doc-big',
        tocId: 'h1',
        since: atSec(2 * 10).toISOString()
      },
      { connection: {}, userId: 'u-old', arrivedAt: atSec(2000).getTime(), enabled: false }
    )) as HistorySectionTimelineReply

    expect(stats.timelineQueries).toBe(1)
    expect(stats.anchorFallbackQueries).toBe(1)
    expect(oldSinceHit.suggestedCompare).toEqual({
      baseVersion: 2,
      targetVersion: 105,
      reason: 'since-changed'
    })

    // 4. Page 2 (`beforeVersion = 6`): starts at v5 down to v1, returns headVersion 105 and no suggestedCompare.
    const page2 = (await reader.handle(
      {
        mode: 'section-timeline',
        documentId: 'doc-big',
        tocId: 'h1',
        beforeVersion: inWindow.nextBeforeVersion!
      },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply

    expect(page2.headVersion).toBe(105)
    expect(page2.hasMoreOlder).toBe(false)
    expect(page2.nextBeforeVersion).toBeNull()
    expect(page2.oldestTrackedVersion).toBe(1)
    expect(page2.suggestedCompare).toBeUndefined()
    expect(stats.timelineQueries).toBe(2)
  })

  test('birth re-key SQL parity distinguishes pure re-key from copied/duplicated section and preamble', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-rk',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({
          [PREAMBLE_SECTION_KEY]: 'preamble-hash',
          'old-key': 'moved-hash',
          'kept-key': 'dup-hash'
        })
      },
      {
        documentId: 'doc-rk',
        version: 2,
        createdAt: atSec(20),
        sectionPrints: prints({
          'new-key': 'moved-hash', // old-key dropped -> pure re-key!
          'kept-key': 'dup-hash',
          'copy-key': 'dup-hash', // kept-key STILL exists -> copy, NOT re-key!
          'from-preamble': 'preamble-hash' // preamble key '' dropped -> NOT a re-key!
        })
      }
    ]

    const { prisma, stats } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({ prisma })

    const rekeyed = (await reader.handle(
      {
        mode: 'section-timeline',
        documentId: 'doc-rk',
        tocId: 'new-key',
        since: atSec(10).toISOString()
      },
      { connection: {}, userId: 'u-1', arrivedAt: atSec(100).getTime(), enabled: true }
    )) as HistorySectionTimelineReply
    expect(rekeyed.entries).toEqual([])
    expect(rekeyed.suggestedCompare).toEqual({
      baseVersion: null,
      targetVersion: 2,
      reason: 'none'
    })
    expect(stats.rekeyQueries).toBe(1)

    const copied = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-rk', tocId: 'copy-key' },
      { connection: {}, userId: null, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(copied.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [2, 1, 'added']
    ])

    const fromPreamble = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-rk', tocId: 'from-preamble' },
      { connection: {}, userId: null, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(fromPreamble.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [2, 1, 'added']
    ])
  })

  test('never caches nonexistent tocId probes, and evictDocument clears both caches', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-c',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ real: 'a' })
      },
      {
        documentId: 'doc-c',
        version: 2,
        createdAt: atSec(20),
        sectionPrints: prints({ real: 'b' })
      }
    ]
    const changeCache = createSectionChangeCache()
    const timelineCache = createSectionTimelineCache()
    const { prisma } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({ prisma, cache: changeCache, timelineCache })

    // Populate both caches with valid reads
    await reader.handle(
      { mode: 'changed-toc', documentId: 'doc-c', since: atSec(10).toISOString() },
      { connection: {}, userId: 'u-1', arrivedAt: atSec(100).getTime(), enabled: true }
    )
    await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-c', tocId: 'real' },
      { connection: {}, userId: null, arrivedAt: null, enabled: true }
    )
    expect(changeCache.size()).toBe(1)
    expect(timelineCache.size()).toBe(1)

    // Flood with nonexistent tocId probes -> LRU cache size stays 1 (valid entry preserved!)
    for (let i = 0; i < 5; i += 1) {
      const probe = (await reader.handle(
        { mode: 'section-timeline', documentId: 'doc-c', tocId: `nonexistent-${i}` },
        { connection: {}, userId: null, arrivedAt: null, enabled: true }
      )) as HistorySectionTimelineReply
      expect(probe.entries).toEqual([])
      expect(probe.degraded).toBeUndefined()
    }
    expect(timelineCache.size()).toBe(1)
    expect(timelineCache.get(sectionTimelineCacheKey('doc-c', 2, undefined, 'real'))).toBeDefined()

    // evictDocument clears BOTH caches
    expect(reader.evictDocument('doc-c')).toBe(2)
    expect(changeCache.get(sectionChangeCacheKey('doc-c', 1, 2))).toBeUndefined()
    expect(timelineCache.size()).toBe(0)
  })

  test('timelineLimiter(1, 2) is strictly isolated from changed-toc / heading-status limiter', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-iso',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ h1: 'a' })
      },
      {
        documentId: 'doc-iso',
        version: 2,
        createdAt: atSec(20),
        sectionPrints: prints({ h1: 'b' })
      }
    ]

    let releaseTimeline1!: () => void
    let releaseTimeline2!: () => void
    let timelineInFlight = 0
    let bothTimelinesEntered!: () => void
    const bothEnteredPromise = new Promise<void>((r) => {
      bothTimelinesEntered = r
    })

    const { prisma } = makeTimelinePrisma(rows, {
      onTimelineQuery: async () => {
        timelineInFlight += 1
        if (timelineInFlight === 1) {
          await new Promise<void>((r) => {
            releaseTimeline1 = r
          })
        } else if (timelineInFlight === 2) {
          bothTimelinesEntered()
          await new Promise<void>((r) => {
            releaseTimeline2 = r
          })
        }
      }
    })

    const reader = createHistorySectionReader({ prisma })
    const visitor1 = {}
    const visitor2 = {}
    const visitor3 = {}

    // Saturate both timelineLimiter slots (2/process) with visitor sockets.
    const t1 = reader.handle(
      { mode: 'section-timeline', documentId: 'doc-iso', tocId: 'h1' },
      { connection: visitor1, userId: null, arrivedAt: null, enabled: true }
    )
    const t2 = reader.handle(
      { mode: 'section-timeline', documentId: 'doc-iso', tocId: 'h1' },
      { connection: visitor2, userId: null, arrivedAt: null, enabled: true }
    )
    await bothEnteredPromise

    // A 3rd visitor timeline read degrades immediately (capped at 2/proc).
    const t3 = await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-iso', tocId: 'h1' },
      { connection: visitor3, userId: null, arrivedAt: null, enabled: true }
    )
    expect(t3).toMatchObject({ mode: 'section-timeline', tocId: 'h1', degraded: true })

    // Meanwhile, a signed-in user's `changed-toc` succeeds immediately on the isolated `limiter`!
    const tocReply = await reader.handle(
      { mode: 'changed-toc', documentId: 'doc-iso', since: atSec(10).toISOString() },
      {
        connection: visitor1,
        userId: 'u-signed-in',
        arrivedAt: atSec(100).getTime(),
        enabled: true
      }
    )
    expect(tocReply).toEqual({
      mode: 'changed-toc',
      changedTocIds: ['h1'],
      anchorVersion: 1,
      headVersion: 2
    })

    releaseTimeline1()
    releaseTimeline2()
    const [r1, r2] = await Promise.all([t1, t2])
    expect(r1).toMatchObject({ mode: 'section-timeline', headVersion: 2 })
    expect(r2).toMatchObject({ mode: 'section-timeline', headVersion: 2 })
  })

  test('fails soft to empty profiles when resolveProfiles throws', async () => {
    const rows: TimelineRowFixture[] = [
      { documentId: 'doc-p', version: 1, createdAt: atSec(10), sectionPrints: prints({ h1: 'a' }) },
      {
        documentId: 'doc-p',
        version: 2,
        createdAt: atSec(20),
        triggeredBy: 'u-1',
        contributors: ['u-1'],
        sectionPrints: prints({ h1: 'b' })
      }
    ]
    const { prisma } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({
      prisma,
      resolveProfiles: async () => {
        throw new Error('supabase down')
      }
    })
    const reply = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-p', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply

    expect(reply.degraded).toBeUndefined()
    expect(reply.entries).toHaveLength(1)
    expect(reply.profiles).toEqual({})
  })

  test('guards malformed non-object/non-string sectionPrints (format-mismatch, never unprinted, never bypasses cache gate)', async () => {
    // 1. Malformed non-object head (`["h1"]`) returns format-mismatch on BOTH page 1 and page 2, never caches.
    const malformedHeadRows: TimelineRowFixture[] = [
      {
        documentId: 'doc-bad',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ h1: 'a' })
      },
      { documentId: 'doc-bad', version: 2, createdAt: atSec(20), sectionPrints: ['h1'] }
    ]
    const timelineCache = createSectionTimelineCache()
    const badHeadMock = makeTimelinePrisma(malformedHeadRows)
    const badHeadReader = createHistorySectionReader({ prisma: badHeadMock.prisma, timelineCache })

    const p1Bad = (await badHeadReader.handle(
      { mode: 'section-timeline', documentId: 'doc-bad', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(p1Bad.coverage).toBe('format-mismatch')
    expect(p1Bad.entries).toEqual([])
    expect(timelineCache.size()).toBe(0)

    const p2Bad = (await badHeadReader.handle(
      { mode: 'section-timeline', documentId: 'doc-bad', tocId: 'h1', beforeVersion: 2 },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(p2Bad.coverage).toBe('format-mismatch')
    expect(timelineCache.size()).toBe(0)

    // 2. Numeric `v: 123` with valid `s: { h1: 'a' }` (`hasTocKey === true`) still never caches format-mismatch!
    const badVRows: TimelineRowFixture[] = [
      {
        documentId: 'doc-bad-v',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: { v: 123, s: { h1: 'a' } }
      }
    ]
    const badVCache = createSectionTimelineCache()
    const badVReader = createHistorySectionReader({
      prisma: makeTimelinePrisma(badVRows).prisma,
      timelineCache: badVCache
    })
    const badVReply = (await badVReader.handle(
      { mode: 'section-timeline', documentId: 'doc-bad-v', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(badVReply.coverage).toBe('format-mismatch')
    expect(badVCache.size()).toBe(0)

    // 3. JSONB array `s: ["h1"]` triggers format-mismatch and does NOT pass visitor cache gate!
    const arraySRows: TimelineRowFixture[] = [
      {
        documentId: 'doc-arr',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: { v: SECTION_PRINT_VERSION, s: ['h1'] }
      }
    ]
    const arrCache = createSectionTimelineCache()
    const arrReader = createHistorySectionReader({
      prisma: makeTimelinePrisma(arraySRows).prisma,
      timelineCache: arrCache
    })
    const arrReply = (await arrReader.handle(
      { mode: 'section-timeline', documentId: 'doc-arr', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(arrReply.coverage).toBe('format-mismatch')
    expect(arrCache.size()).toBe(0)
  })

  test('prevents in-flight read racing evictDocument from poisoning SectionTimelineCache', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-race',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ h1: 'a' })
      },
      {
        documentId: 'doc-race',
        version: 2,
        createdAt: atSec(20),
        sectionPrints: prints({ h1: 'b' })
      }
    ]

    let releaseFirstQuery!: () => void
    let firstQueryEntered!: () => void
    const firstEntered = new Promise<void>((r) => {
      firstQueryEntered = r
    })
    let calls = 0

    const { prisma, stats } = makeTimelinePrisma(rows, {
      onTimelineQuery: async () => {
        calls += 1
        if (calls === 1) {
          firstQueryEntered()
          await new Promise<void>((r) => {
            releaseFirstQuery = r
          })
        }
      }
    })
    const timelineCache = createSectionTimelineCache()
    const reader = createHistorySectionReader({ prisma, timelineCache })

    const inFlight = reader.handle(
      { mode: 'section-timeline', documentId: 'doc-race', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )
    await firstEntered

    // While request 1 is in flight, version 3 lands and evictDocument fires!
    rows.push({
      documentId: 'doc-race',
      version: 3,
      createdAt: atSec(30),
      sectionPrints: prints({ h1: 'c' })
    })
    reader.evictDocument('doc-race')

    releaseFirstQuery()
    const staleReply = (await inFlight) as HistorySectionTimelineReply
    expect(staleReply.headVersion).toBe(2)
    // Stale read MUST NOT poison the cache!
    expect(timelineCache.size()).toBe(0)
    expect(timelineCache.trackedDocCount()).toBe(0)

    // Next request immediately sees version 3!
    const freshReply = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-race', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(freshReply.headVersion).toBe(3)
    expect(stats.timelineQueries).toBe(2)
    expect(timelineCache.size()).toBe(1)
  })

  test('does not poison shared timelineCache when caller-specific anchor check leaves oldestBirth unverified', async () => {
    // v1 has old-key:'H', v2 deletes old-key, v3 adds brand-new new-key:'H', v4 unrelated save.
    // User A with since=v1 checks (v1, v4) -> rekeyed=true for suggestedCompare, MUST NOT splice v3 or cache!
    // Visitor B next checks (v2, v3) -> rekeyed=false, sees real 'added' at v3 and caches canonical entries!
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-iso-birth',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ 'old-key': 'H' })
      },
      { documentId: 'doc-iso-birth', version: 2, createdAt: atSec(20), sectionPrints: prints({}) },
      {
        documentId: 'doc-iso-birth',
        version: 3,
        createdAt: atSec(30),
        sectionPrints: prints({ 'new-key': 'H' })
      },
      {
        documentId: 'doc-iso-birth',
        version: 4,
        createdAt: atSec(40),
        sectionPrints: prints({ 'new-key': 'H', other: 'x' })
      }
    ]
    const timelineCache = createSectionTimelineCache()
    const { prisma, stats } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({ prisma, timelineCache })

    const userA = (await reader.handle(
      {
        mode: 'section-timeline',
        documentId: 'doc-iso-birth',
        tocId: 'new-key',
        since: atSec(10).toISOString()
      },
      { connection: {}, userId: 'u-a', arrivedAt: atSec(100).getTime(), enabled: false }
    )) as HistorySectionTimelineReply
    // Priority 1 (`since-changed` against v1) is suppressed; v3 is NOT spliced and NOT cached.
    expect(userA.suggestedCompare).toEqual({
      baseVersion: 2,
      targetVersion: 4,
      reason: 'last-section-edit',
      lastEditVersion: 3,
      lastEditAt: atSec(30).toISOString()
    })
    expect(userA.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [3, 2, 'added']
    ])
    expect(timelineCache.size()).toBe(0)

    const visitorB = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-iso-birth', tocId: 'new-key' },
      { connection: {}, userId: null, arrivedAt: null, enabled: false }
    )) as HistorySectionTimelineReply
    expect(visitorB.entries.map((e) => [e.version, e.beforeVersion, e.changeKind])).toEqual([
      [3, 2, 'added']
    ])
    expect(visitorB.suggestedCompare).toEqual({
      baseVersion: 2,
      targetVersion: 4,
      reason: 'last-section-edit',
      lastEditVersion: 3,
      lastEditAt: atSec(30).toISOString()
    })
    expect(stats.timelineQueries).toBe(2)
    expect(timelineCache.size()).toBe(1)
  })

  test('bounds latestHeadByDoc in createSectionTimelineCache across LRU eviction and TTL expiry', () => {
    let clock = 1_000
    const cache = createSectionTimelineCache({ maxEntries: 2, ttlMs: 60_000, now: () => clock })
    const makePage = (headVersion: number, tocId: string) => ({
      baseReply: {
        mode: 'section-timeline' as const,
        tocId,
        headVersion,
        entries: [],
        hasMoreOlder: false,
        nextBeforeVersion: null,
        coverage: 'complete' as const,
        oldestTrackedVersion: 1,
        profiles: {}
      },
      formVersion: SECTION_PRINT_VERSION,
      headPrint: 'p',
      anchorWindow: null,
      windowComplete: true
    })

    cache.set(sectionTimelineCacheKey('doc-1', 5, undefined, 'h1'), 'doc-1', 5, makePage(5, 'h1'))
    cache.set(sectionTimelineCacheKey('doc-2', 5, undefined, 'h1'), 'doc-2', 5, makePage(5, 'h1'))
    expect(cache.size()).toBe(2)
    expect(cache.trackedDocCount()).toBe(2)

    // Inserting doc-3 evicts doc-1 via LRU -> doc-1 is pruned from latestHeadByDoc too!
    cache.set(sectionTimelineCacheKey('doc-3', 5, undefined, 'h1'), 'doc-3', 5, makePage(5, 'h1'))
    expect(cache.size()).toBe(2)
    expect(cache.trackedDocCount()).toBe(2)
    expect(cache.getLatest('doc-1', undefined, 'h1')).toBeUndefined()

    // Expire doc-2 and doc-3; get() prunes expired entry and its trackedDocCount entry.
    clock += 60_001
    expect(cache.get(sectionTimelineCacheKey('doc-2', 5, undefined, 'h1'))).toBeUndefined()
    expect(cache.size()).toBe(1)
    expect(cache.trackedDocCount()).toBe(1)

    // Expired prevHead for doc-3 (headVersion 5) must purge expired keys atomically and NOT block headVersion 2!
    cache.set(sectionTimelineCacheKey('doc-3', 2, undefined, 'h1'), 'doc-3', 2, makePage(2, 'h1'))
    expect(cache.getLatest('doc-3', undefined, 'h1')?.baseReply.headVersion).toBe(2)
    expect(cache.size()).toBe(1)
    expect(cache.trackedDocCount()).toBe(1)

    // getLatest() on an expired multi-key doc drains all its entries and docState atomically!
    const multiCache = createSectionTimelineCache({
      maxEntries: 10,
      ttlMs: 60_000,
      now: () => clock
    })
    multiCache.set(
      sectionTimelineCacheKey('doc-m', 5, undefined, 'h1'),
      'doc-m',
      5,
      makePage(5, 'h1')
    )
    multiCache.set(
      sectionTimelineCacheKey('doc-m', 5, undefined, 'h2'),
      'doc-m',
      5,
      makePage(5, 'h2')
    )
    expect(multiCache.size()).toBe(2)
    expect(multiCache.trackedDocCount()).toBe(1)
    clock += 60_001
    expect(multiCache.getLatest('doc-m', undefined, 'h1')).toBeUndefined()
    expect(multiCache.size()).toBe(0)
    expect(multiCache.trackedDocCount()).toBe(0)
  })
})

describe('dispatchHistorySectionStateless (eviction, visitor access, cooldown, envelope echo)', () => {
  const makeFakeConnection = (userId: string | null = null) => {
    const sent: Record<string, unknown>[] = []
    const conn = {
      context: userId ? { user: { sub: userId }, arrivedAt: atSec(100).getTime() } : {},
      readOnly: false,
      sendStateless: (raw: string) => {
        sent.push(JSON.parse(raw) as Record<string, unknown>)
      },
      close: () => {},
      webSocket: { close: () => {} },
      sent
    }
    return conn
  }

  test('rejects evicted sockets and sealed rooms immediately with 0 DB queries and echoed envelope fields', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-sec',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ h1: 'a' })
      },
      {
        documentId: 'doc-sec',
        version: 2,
        createdAt: atSec(20),
        sectionPrints: prints({ h1: 'b' })
      }
    ]
    const { prisma, stats } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({ prisma })
    const cooldown = createSectionTimelineCooldown()

    const evictedConn = makeFakeConnection('u-removed')
    const roomDoc = {
      name: 'doc-sec',
      getConnections: () => [evictedConn]
    }
    handleDocumentAccessEvent(roomDoc as unknown as Document, 'doc-sec', {
      documentId: 'doc-sec',
      ownerId: 'owner-1',
      action: 'access-removed',
      userIds: ['u-removed'],
      timestamp: T0.toISOString()
    })
    expect(isConnectionEvicted(evictedConn)).toBe(true)
    evictedConn.sent.length = 0

    await dispatchHistorySectionStateless({
      payload: {
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        documentId: 'doc-sec',
        tocId: 'h1',
        beforeVersion: 50,
        since: atSec(10).toISOString()
      },
      connection: evictedConn,
      document: roomDoc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted
    })

    expect(stats.totalQueries).toBe(0)
    expect(evictedConn.sent).toEqual([
      {
        msg: 'history.response',
        type: SECTION_TYPE,
        documentId: 'doc-sec',
        mode: 'section-timeline',
        tocId: 'h1',
        beforeVersion: 50,
        since: atSec(10).toISOString(),
        response: null,
        error: HISTORY_FAILED,
        reason: 'unauthorized'
      }
    ])

    // Sealed room rejection (even for an untouched connection reference)
    const otherConn = makeFakeConnection('u-other')
    const purgedDoc = { name: 'doc-sec', getConnections: () => [] }
    handleDocumentAccessEvent(purgedDoc as unknown as Document, 'doc-sec', {
      documentId: 'doc-sec',
      ownerId: 'owner-1',
      deleted: true,
      purged: true,
      timestamp: T0.toISOString()
    })
    expect(isRoomSealed(purgedDoc)).toBe(true)

    await dispatchHistorySectionStateless({
      payload: {
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        documentId: 'doc-sec',
        tocId: 'h1'
      },
      connection: otherConn,
      document: purgedDoc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted
    })
    expect(stats.totalQueries).toBe(0)
    expect(otherConn.sent[0]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      error: HISTORY_FAILED,
      reason: 'unauthorized'
    })
  })

  test('enforces 500 ms signed-in / 1500 ms visitor cooldown on section-timeline only without throttling changed-toc', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-cd',
        version: 1,
        createdAt: atSec(10),
        sectionPrints: prints({ h1: 'a' })
      },
      { documentId: 'doc-cd', version: 2, createdAt: atSec(20), sectionPrints: prints({ h1: 'b' }) }
    ]
    const { prisma } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({ prisma })
    const cooldown = createSectionTimelineCooldown()
    const doc = { name: 'doc-cd' }

    // Signed-in user: 500 ms cooldown
    let clock = 10_000
    const signedIn = makeFakeConnection('u-1')
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1', beforeVersion: 2 },
      connection: signedIn,
      document: doc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(signedIn.sent[0]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      beforeVersion: 2,
      headVersion: 2
    })
    expect(signedIn.sent[0]?.degraded).toBeUndefined()

    // Immediate parallel `changed-toc` on the SAME connection is NEVER throttled by timeline cooldown!
    clock += 10
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'changed-toc', since: atSec(10).toISOString() },
      connection: signedIn,
      document: doc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(signedIn.sent[1]).toMatchObject({
      mode: 'changed-toc',
      changedTocIds: ['h1']
    })

    // Second `section-timeline` within 500 ms degrades softly with full echo (no `history_failed`)
    clock += SECTION_TIMELINE_COOLDOWN_SIGNED_IN_MS - 50
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1', beforeVersion: 2 },
      connection: signedIn,
      document: doc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(signedIn.sent[2]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      beforeVersion: 2,
      degraded: true
    })
    expect(signedIn.sent[2]?.error).toBeUndefined()

    // Past 500 ms: allowed again!
    clock += 50
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' },
      connection: signedIn,
      document: doc,
      reader,
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(signedIn.sent[3]?.degraded).toBeUndefined()

    // Anonymous visitor: 1500 ms cooldown, decoupled from DOC_SECTION_CHANGE_LINE=false
    const visitor = makeFakeConnection(null)
    clock = 20_000
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' },
      connection: visitor,
      document: doc,
      reader,
      sectionChangeLineEnabled: false,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(visitor.sent[0]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      headVersion: 2
    })
    expect(visitor.sent[0]?.degraded).toBeUndefined()

    clock += SECTION_TIMELINE_COOLDOWN_ANON_MS - 100
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' },
      connection: visitor,
      document: doc,
      reader,
      sectionChangeLineEnabled: false,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(visitor.sent[1]).toMatchObject({
      mode: 'section-timeline',
      tocId: 'h1',
      degraded: true
    })

    clock += 100
    await dispatchHistorySectionStateless({
      payload: { msg: SECTION_TYPE, mode: 'section-timeline', tocId: 'h1' },
      connection: visitor,
      document: doc,
      reader,
      sectionChangeLineEnabled: false,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted,
      now: () => clock
    })
    expect(visitor.sent[2]?.degraded).toBeUndefined()
  })

  test('echoes mode, tocId, and beforeVersion on history_failed error responses (invalid mode & unexpected throw)', async () => {
    const conn = makeFakeConnection('u-1')
    const doc = { name: 'doc-err' }
    const cooldown = createSectionTimelineCooldown()

    // 1. Invalid mode still echoes mode, tocId, beforeVersion, and since
    await dispatchHistorySectionStateless({
      payload: {
        msg: SECTION_TYPE,
        mode: 'unknown-mode',
        tocId: 'h1',
        beforeVersion: 42,
        since: atSec(10).toISOString()
      },
      connection: conn,
      document: doc,
      reader: {
        handle: async () => {
          throw new Error('should not run')
        }
      },
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted
    })
    expect(conn.sent[0]).toEqual({
      msg: 'history.response',
      type: SECTION_TYPE,
      documentId: 'doc-err',
      mode: 'unknown-mode',
      tocId: 'h1',
      beforeVersion: 42,
      since: atSec(10).toISOString(),
      response: null,
      error: HISTORY_FAILED
    })

    // 2. Unexpected reader throw echoes mode, tocId, and beforeVersion
    await dispatchHistorySectionStateless({
      payload: {
        msg: SECTION_TYPE,
        mode: 'section-timeline',
        tocId: 'h2',
        beforeVersion: 99
      },
      connection: conn,
      document: doc,
      reader: {
        handle: async () => {
          throw new Error('unexpected crash')
        }
      },
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted
    })
    expect(conn.sent[1]).toEqual({
      msg: 'history.response',
      type: SECTION_TYPE,
      documentId: 'doc-err',
      mode: 'section-timeline',
      tocId: 'h2',
      beforeVersion: 99,
      response: null,
      error: HISTORY_FAILED
    })

    // 3. Oversized `since` (> 64 chars) is never echoed back on error frames
    await dispatchHistorySectionStateless({
      payload: {
        msg: SECTION_TYPE,
        mode: 'unknown-mode',
        tocId: 'h1',
        since: 'x'.repeat(128)
      },
      connection: conn,
      document: doc,
      reader: {
        handle: async () => {
          throw new Error('should not run')
        }
      },
      sectionChangeLineEnabled: true,
      timelineCooldown: cooldown,
      isRoomSealed,
      isConnectionEvicted
    })
    expect(conn.sent[2]).toEqual({
      msg: 'history.response',
      type: SECTION_TYPE,
      documentId: 'doc-err',
      mode: 'unknown-mode',
      tocId: 'h1',
      response: null,
      error: HISTORY_FAILED
    })
  })
})

describe('section-timeline post-cache viewer AI provenance masking (#899)', () => {
  test('projects viaApp post-cache on BOTH page 1 and page 2 without cross-viewer brand leaks or redundant Supabase calls', async () => {
    const authorA = 'author-a'
    const viewerB = 'viewer-b'
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-mask',
        version: 4,
        createdAt: atSec(40),
        trigger: 'mcp',
        triggeredBy: authorA,
        viaApp: 'Claude',
        contributors: [authorA],
        sectionPrints: prints({ h1: 'p4' })
      },
      {
        documentId: 'doc-mask',
        version: 3,
        createdAt: atSec(30),
        trigger: 'websocket',
        triggeredBy: viewerB,
        viaApp: null,
        contributors: [viewerB],
        sectionPrints: prints({ h1: 'p3' })
      },
      {
        documentId: 'doc-mask',
        version: 2,
        createdAt: atSec(20),
        trigger: 'mcp',
        triggeredBy: authorA,
        viaApp: 'ChatGPT',
        contributors: [authorA],
        sectionPrints: prints({ h1: 'p2' })
      },
      {
        documentId: 'doc-mask',
        version: 1,
        createdAt: atSec(10),
        trigger: 'websocket',
        triggeredBy: authorA,
        viaApp: null,
        contributors: [authorA],
        sectionPrints: prints({ h1: 'p1' })
      }
    ]

    const { prisma, stats, sqls } = makeTimelinePrisma(rows)
    const maskLookups: string[][] = []
    const reader = createHistorySectionReader({
      prisma,
      timelineCache: createSectionTimelineCache(),
      loadMaskedAiAuthorIds: async (userIds) => {
        maskLookups.push([...userIds])
        return new Set([authorA])
      }
    })

    // 1. Author A warms page 1 cache: sees own verified brands with ZERO mask preference queries.
    const authorP1 = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-mask', tocId: 'h1' },
      { connection: {}, userId: authorA, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(sqls[0]).toContain('d."viaApp"')
    expect(authorP1.entries.map((e) => [e.version, e.viaApp])).toEqual([
      [4, 'Claude'],
      [3, null],
      [2, 'ChatGPT']
    ])
    expect(maskLookups).toEqual([])
    expect(stats.timelineQueries).toBe(1)

    // 2. Viewer B hits the exact same page 1 cache entry: masked to 'AI', zero extra SQL query.
    const viewerP1 = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-mask', tocId: 'h1' },
      { connection: {}, userId: viewerB, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(viewerP1.entries.map((e) => [e.version, e.viaApp])).toEqual([
      [4, 'AI'],
      [3, null],
      [2, 'AI']
    ])
    expect(stats.timelineQueries).toBe(1)
    expect(maskLookups).toEqual([[authorA]])

    // 3. Viewer B warms page 2 cache (`beforeVersion: 3`): sees 'AI', SQL selects `d."viaApp"`.
    const viewerP2 = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-mask', tocId: 'h1', beforeVersion: 3 },
      { connection: {}, userId: viewerB, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(sqls[1]).toContain('d."viaApp"')
    expect(viewerP2.entries.map((e) => [e.version, e.viaApp])).toEqual([[2, 'AI']])
    expect(stats.timelineQueries).toBe(2)

    // 4. Author A hits the exact same page 2 cache entry: STILL sees own 'ChatGPT' brand!
    const authorP2 = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-mask', tocId: 'h1', beforeVersion: 3 },
      { connection: {}, userId: authorA, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(authorP2.entries.map((e) => [e.version, e.viaApp])).toEqual([[2, 'ChatGPT']])
    expect(stats.timelineQueries).toBe(2)
  })

  test('fails closed to AI for non-author viewers when mask preference lookup throws', async () => {
    const rows: TimelineRowFixture[] = [
      {
        documentId: 'doc-fail-closed',
        version: 2,
        createdAt: atSec(20),
        trigger: 'mcp',
        triggeredBy: 'author-x',
        viaApp: 'Claude',
        contributors: ['author-x'],
        sectionPrints: prints({ h1: 'p2' })
      },
      {
        documentId: 'doc-fail-closed',
        version: 1,
        createdAt: atSec(10),
        trigger: 'websocket',
        triggeredBy: 'author-x',
        viaApp: null,
        contributors: ['author-x'],
        sectionPrints: prints({ h1: 'p1' })
      }
    ]

    const { prisma } = makeTimelinePrisma(rows)
    const reader = createHistorySectionReader({
      prisma,
      timelineCache: createSectionTimelineCache(),
      loadMaskedAiAuthorIds: async () => {
        throw new Error('supabase timeout')
      }
    })

    const anonReply = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-fail-closed', tocId: 'h1' },
      { connection: {}, userId: null, arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(anonReply.entries.map((e) => [e.version, e.viaApp])).toEqual([[2, 'AI']])

    // Author still sees their own brand even while Supabase mask lookup is down.
    const authorReply = (await reader.handle(
      { mode: 'section-timeline', documentId: 'doc-fail-closed', tocId: 'h1' },
      { connection: {}, userId: 'author-x', arrivedAt: null, enabled: true }
    )) as HistorySectionTimelineReply
    expect(authorReply.entries.map((e) => [e.version, e.viaApp])).toEqual([[2, 'Claude']])
  })
})
