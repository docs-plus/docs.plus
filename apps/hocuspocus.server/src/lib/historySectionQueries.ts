import { PREAMBLE_SECTION_KEY } from '@docs.plus/doc-diff'

import type { PrismaClient } from '../generated/prisma/client'
import type { VersionTrigger } from '../types/versionTrigger'
import {
  SECTION_TIMELINE_PAGE_SIZE,
  type SectionScanRow,
  type SectionTimelineAnchorRow,
  type SectionTimelineScanRow
} from './historySectionTypes'

export type SectionPrismaClient = Pick<PrismaClient, '$queryRaw'>

interface AnchorAndHeadSqlRow {
  headVersion: number
  headCreatedAt: Date | string
  headTrigger: string | null
  headTriggeredBy: string | null
  headContributors: string[] | null
  headPrints: unknown
  anchorVersion: number | null
  anchorCreatedAt: Date | string | null
  anchorPrints: unknown
}

export interface AnchorAndHeadRow {
  headVersion: number
  headCreatedAt: Date
  headTrigger: string | null
  headTriggeredBy: string | null
  headContributors: string[]
  headPrints: unknown
  anchorVersion: number | null
  anchorCreatedAt: Date | null
  anchorPrints: unknown
}

interface HeadingScanSqlRow {
  version: number
  createdAt: Date | string
  trigger: string | null
  triggeredBy: string | null
  contributors: string[] | null
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
}

interface TimelineScanSqlRow {
  version: number
  createdAt: Date | string
  commitMessage: string | null
  trigger: VersionTrigger | null
  triggeredBy: string | null
  viaApp: string | null
  contributors: string[] | null
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
  hasTocKey: boolean | null
}

interface TimelinePage2SqlRow extends TimelineScanSqlRow {
  headVersion: number | null
  headHasPrints: boolean | null
  headPrintVersion: string | null
}

export type TimelinePageResult =
  | { page: 1; rows: SectionTimelineScanRow[]; hasTocKey: boolean }
  | {
      page: 2
      rows: SectionTimelineScanRow[]
      hasTocKey: boolean
      headMeta?: {
        headVersion: number | null
        headHasPrints: boolean | undefined
        expectedPrintVersion: string | null
      }
    }

interface AnchorPrintSqlRow {
  version: number
  createdAt: Date | string
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
}

interface RekeyCheckSqlRow {
  rekeyed: boolean
}

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value))

const normalizeContributors = (value: string[] | null): string[] =>
  Array.isArray(value) ? value : []

const toTimelineScanRow = (r: TimelineScanSqlRow): SectionTimelineScanRow => ({
  version: r.version,
  createdAt: toDate(r.createdAt),
  commitMessage: r.commitMessage,
  trigger: r.trigger,
  triggeredBy: r.triggeredBy,
  viaApp: r.viaApp ?? null,
  contributors: normalizeContributors(r.contributors),
  hasPrints: r.hasPrints,
  printVersion: r.printVersion,
  sectionPrint: r.sectionPrint
})

/**
 * Single-pass MVCC-consistent Head + Anchor lookup in 1 RTT.
 * Comparing `"createdAt" <= ${sinceDate}` without `::timestamptz` preserves index scans.
 * Keep the `(createdAt DESC, version DESC)` / oldest tiebreak in sync with `documentAnchor.ts`.
 */
export async function readAnchorAndHead(
  db: SectionPrismaClient,
  documentId: string,
  sinceDate: Date
): Promise<AnchorAndHeadRow | null> {
  const rows = await db.$queryRaw<AnchorAndHeadSqlRow[]>`
    WITH head AS (
      SELECT version, "createdAt", trigger, "triggeredBy", contributors, "sectionPrints"
      FROM "Documents" WHERE "documentId" = ${documentId} ORDER BY version DESC LIMIT 1
    ),
    anchor_exact AS (
      SELECT version, "createdAt", "sectionPrints" FROM "Documents"
      WHERE "documentId" = ${documentId} AND "createdAt" <= ${sinceDate}
      ORDER BY "createdAt" DESC, version DESC LIMIT 1
    ),
    anchor_oldest AS (
      SELECT version, "createdAt", "sectionPrints" FROM "Documents"
      WHERE "documentId" = ${documentId} AND NOT EXISTS (SELECT 1 FROM anchor_exact)
      ORDER BY "createdAt" ASC, version ASC LIMIT 1
    ),
    anchor AS (
      SELECT version, "createdAt", "sectionPrints" FROM anchor_exact
      UNION ALL
      SELECT version, "createdAt", "sectionPrints" FROM anchor_oldest
      LIMIT 1
    )
    SELECT
      h.version AS "headVersion", h."createdAt" AS "headCreatedAt",
      h.trigger AS "headTrigger", h."triggeredBy" AS "headTriggeredBy",
      h.contributors AS "headContributors",
      CASE WHEN a.version < h.version THEN h."sectionPrints" ELSE NULL END AS "headPrints",
      a.version AS "anchorVersion", a."createdAt" AS "anchorCreatedAt",
      CASE WHEN a.version < h.version THEN a."sectionPrints" ELSE NULL END AS "anchorPrints"
    FROM head h LEFT JOIN anchor a ON true
  `
  const row = rows[0]
  if (!row) return null
  return {
    headVersion: row.headVersion,
    headCreatedAt: toDate(row.headCreatedAt),
    headTrigger: row.headTrigger,
    headTriggeredBy: row.headTriggeredBy,
    headContributors: normalizeContributors(row.headContributors),
    headPrints: row.headPrints,
    anchorVersion: row.anchorVersion,
    anchorCreatedAt: row.anchorCreatedAt !== null ? toDate(row.anchorCreatedAt) : null,
    anchorPrints: row.anchorPrints
  }
}

// Guarded `LATERAL jsonb_to_record` extraction prevents throws on non-object JSONB
// and never reads `Documents.data`.
export async function readHeadingScanPage(
  db: SectionPrismaClient,
  documentId: string,
  tocId: string,
  anchorVersion: number,
  cursorMaxVersion: number,
  pageSize: number
): Promise<SectionScanRow[]> {
  const page = await db.$queryRaw<HeadingScanSqlRow[]>`
    SELECT
      d.version,
      d."createdAt",
      d.trigger,
      d."triggeredBy",
      d.contributors,
      (d."sectionPrints" IS NOT NULL) AS "hasPrints",
      CASE
        WHEN jsonb_typeof(sp.v) = 'string' AND jsonb_typeof(sp.s) = 'object'
        THEN NULLIF(sp.v #>> '{}', '')
        ELSE NULL
      END AS "printVersion",
      CASE
        WHEN jsonb_typeof(sec.val) = 'string'
        THEN NULLIF(sec.val #>> '{}', '')
        ELSE NULL
      END AS "sectionPrint"
    FROM "Documents" d
    LEFT JOIN LATERAL jsonb_to_record(
      CASE WHEN jsonb_typeof(d."sectionPrints") = 'object' THEN d."sectionPrints" ELSE NULL END
    ) AS sp(v jsonb, s jsonb) ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(sp.s) = 'object' THEN sp.s -> ${tocId} ELSE NULL END AS val
    ) AS sec ON true
    WHERE d."documentId" = ${documentId}
      AND d.version > ${anchorVersion}::int4 AND d.version <= ${cursorMaxVersion}::int4
    ORDER BY d.version DESC LIMIT ${pageSize}::int4
  `
  return page.map((r) => ({
    version: r.version,
    createdAt: toDate(r.createdAt),
    trigger: r.trigger,
    triggeredBy: r.triggeredBy,
    contributors: normalizeContributors(r.contributors),
    hasPrints: r.hasPrints,
    printVersion: r.printVersion,
    sectionPrint: r.sectionPrint
  }))
}

export async function readTimelinePage(
  db: SectionPrismaClient,
  documentId: string,
  tocId: string,
  beforeVersion: number | undefined
): Promise<TimelinePageResult> {
  const limit = SECTION_TIMELINE_PAGE_SIZE + 1
  if (beforeVersion === undefined) {
    const rows = await db.$queryRaw<TimelineScanSqlRow[]>`
      SELECT
        d.version,
        d."createdAt",
        d."commitMessage",
        d.trigger,
        d."triggeredBy",
        d."viaApp",
        d.contributors,
        (d."sectionPrints" IS NOT NULL) AS "hasPrints",
        CASE
          WHEN jsonb_typeof(sp.v) = 'string' AND jsonb_typeof(sp.s) = 'object'
          THEN NULLIF(sp.v #>> '{}', '')
          ELSE NULL
        END AS "printVersion",
        CASE
          WHEN jsonb_typeof(sec.val) = 'string'
          THEN NULLIF(sec.val #>> '{}', '')
          ELSE NULL
        END AS "sectionPrint",
        (sec.val IS NOT NULL) AS "hasTocKey"
      FROM "Documents" d
      LEFT JOIN LATERAL jsonb_to_record(
        CASE WHEN jsonb_typeof(d."sectionPrints") = 'object' THEN d."sectionPrints" ELSE NULL END
      ) AS sp(v jsonb, s jsonb) ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(sp.s) = 'object' THEN sp.s -> ${tocId} ELSE NULL END AS val
      ) AS sec ON true
      WHERE d."documentId" = ${documentId}
      ORDER BY d.version DESC
      LIMIT ${limit}::int4
    `
    return {
      page: 1,
      rows: rows.map(toTimelineScanRow),
      hasTocKey: rows[0]?.hasTocKey === true
    }
  }

  const rows = await db.$queryRaw<TimelinePage2SqlRow[]>`
    WITH head AS MATERIALIZED (
      SELECT
        h.version,
        (h."sectionPrints" IS NOT NULL) AS "headHasPrints",
        CASE
          WHEN jsonb_typeof(hsp.v) = 'string' AND jsonb_typeof(hsp.s) = 'object'
          THEN NULLIF(hsp.v #>> '{}', '')
          ELSE NULL
        END AS "printVersion"
      FROM (
        SELECT version, "sectionPrints"
        FROM "Documents"
        WHERE "documentId" = ${documentId}
        ORDER BY version DESC
        LIMIT 1
      ) h
      LEFT JOIN LATERAL jsonb_to_record(
        CASE WHEN jsonb_typeof(h."sectionPrints") = 'object' THEN h."sectionPrints" ELSE NULL END
      ) AS hsp(v jsonb, s jsonb) ON true
    )
    SELECT
      d.version,
      d."createdAt",
      d."commitMessage",
      d.trigger,
      d."triggeredBy",
      d."viaApp",
      d.contributors,
      (d."sectionPrints" IS NOT NULL) AS "hasPrints",
      CASE
        WHEN jsonb_typeof(sp.v) = 'string' AND jsonb_typeof(sp.s) = 'object'
        THEN NULLIF(sp.v #>> '{}', '')
        ELSE NULL
      END AS "printVersion",
      CASE
        WHEN jsonb_typeof(sec.val) = 'string'
        THEN NULLIF(sec.val #>> '{}', '')
        ELSE NULL
      END AS "sectionPrint",
      (sec.val IS NOT NULL) AS "hasTocKey",
      h.version AS "headVersion",
      h."headHasPrints" AS "headHasPrints",
      h."printVersion" AS "headPrintVersion"
    FROM "Documents" d
    LEFT JOIN head h ON true
    LEFT JOIN LATERAL jsonb_to_record(
      CASE WHEN jsonb_typeof(d."sectionPrints") = 'object' THEN d."sectionPrints" ELSE NULL END
    ) AS sp(v jsonb, s jsonb) ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(sp.s) = 'object' THEN sp.s -> ${tocId} ELSE NULL END AS val
    ) AS sec ON true
    WHERE d."documentId" = ${documentId}
      AND d.version < ${beforeVersion}::int4
    ORDER BY d.version DESC
    LIMIT ${limit}::int4
  `
  return {
    page: 2,
    rows: rows.map(toTimelineScanRow),
    hasTocKey: rows.some((r) => r.hasTocKey === true),
    ...(rows.length > 0
      ? {
          headMeta: {
            headVersion: rows[0].headVersion,
            headHasPrints: rows[0].headHasPrints ?? undefined,
            expectedPrintVersion: rows[0].headPrintVersion
          }
        }
      : {})
  }
}

export async function readAnchorPrint(
  db: SectionPrismaClient,
  documentId: string,
  sinceDate: Date,
  tocId: string
): Promise<SectionTimelineAnchorRow | null> {
  const rows = await db.$queryRaw<AnchorPrintSqlRow[]>`
    WITH anchor_exact AS (
      SELECT version, "createdAt", "sectionPrints"
      FROM "Documents"
      WHERE "documentId" = ${documentId} AND "createdAt" <= ${sinceDate}
      ORDER BY "createdAt" DESC, version DESC
      LIMIT 1
    ),
    anchor_oldest AS (
      SELECT version, "createdAt", "sectionPrints"
      FROM "Documents"
      WHERE "documentId" = ${documentId} AND NOT EXISTS (SELECT 1 FROM anchor_exact)
      ORDER BY "createdAt" ASC, version ASC
      LIMIT 1
    ),
    anchor AS (
      SELECT version, "createdAt", "sectionPrints" FROM anchor_exact
      UNION ALL
      SELECT version, "createdAt", "sectionPrints" FROM anchor_oldest
      LIMIT 1
    )
    SELECT
      a.version,
      a."createdAt",
      (a."sectionPrints" IS NOT NULL) AS "hasPrints",
      CASE
        WHEN jsonb_typeof(sp.v) = 'string' AND jsonb_typeof(sp.s) = 'object'
        THEN NULLIF(sp.v #>> '{}', '')
        ELSE NULL
      END AS "printVersion",
      CASE
        WHEN jsonb_typeof(sec.val) = 'string'
        THEN NULLIF(sec.val #>> '{}', '')
        ELSE NULL
      END AS "sectionPrint"
    FROM anchor a
    LEFT JOIN LATERAL jsonb_to_record(
      CASE WHEN jsonb_typeof(a."sectionPrints") = 'object' THEN a."sectionPrints" ELSE NULL END
    ) AS sp(v jsonb, s jsonb) ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(sp.s) = 'object' THEN sp.s -> ${tocId} ELSE NULL END AS val
    ) AS sec ON true
  `
  const row = rows[0]
  if (!row) return null
  return {
    version: row.version,
    createdAtMs: toDate(row.createdAt).getTime(),
    hasPrints: row.hasPrints,
    printVersion: row.printVersion,
    sectionPrint: row.sectionPrint
  }
}

/**
 * Full `isRekeyedSectionPrint` parity in SQL: true iff `upperPrint` existed in `lower.s`
 * under a non-preamble key `k` AND `k` no longer exists in `upper.s`.
 */
export async function readBirthRekeyed(
  db: SectionPrismaClient,
  documentId: string,
  lowerVersion: number,
  upperVersion: number,
  upperPrint: string
): Promise<boolean> {
  const rows = await db.$queryRaw<RekeyCheckSqlRow[]>`
    SELECT EXISTS (
      SELECT 1
      FROM "Documents" lower_doc
      JOIN "Documents" upper_doc
        ON upper_doc."documentId" = lower_doc."documentId"
       AND upper_doc.version = ${upperVersion}::int4
      CROSS JOIN LATERAL jsonb_each_text(
        CASE
          WHEN jsonb_typeof(lower_doc."sectionPrints" -> 's') = 'object'
          THEN lower_doc."sectionPrints" -> 's'
          ELSE '{}'::jsonb
        END
      ) AS kv(k, v)
      WHERE lower_doc."documentId" = ${documentId}
        AND lower_doc.version = ${lowerVersion}::int4
        AND lower_doc."sectionPrints" IS NOT NULL
        AND upper_doc."sectionPrints" IS NOT NULL
        AND jsonb_typeof(upper_doc."sectionPrints" -> 's') = 'object'
        AND kv.k <> ${PREAMBLE_SECTION_KEY}
        AND kv.v = ${upperPrint}
        AND NOT ((upper_doc."sectionPrints" -> 's') ? kv.k)
    ) AS rekeyed
  `
  return rows[0]?.rekeyed === true
}
