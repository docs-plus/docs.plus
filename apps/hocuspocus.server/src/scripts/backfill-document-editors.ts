#!/usr/bin/env bun
/**
 * Backfills `DocumentEditor` rows from `Documents.contributors`, `Documents.triggeredBy`,
 * and non-anonymous `DocumentClientAuthor` rows. Dry run by default; pass `--apply` to write.
 * Run: bun --env-file=../../.env.local src/scripts/backfill-document-editors.ts [--apply]
 */
import type { PrismaClient } from '../generated/prisma/client'
import { prisma, shutdownDatabase } from '../lib/prisma'

const UUID_SQL_REGEX = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

export interface BackfillEditorsSummary {
  candidates: number
  documents: number
  inserts: number
  updates: number
  written: number
}

export async function backfillDocumentEditors(
  db: Pick<PrismaClient, '$queryRaw' | '$executeRaw'>,
  options: { apply: boolean; documentId?: string }
): Promise<BackfillEditorsSummary> {
  const docFilter = options.documentId ?? null
  const [counts] = await db.$queryRaw<
    { candidates: bigint; documents: bigint; inserts: bigint; updates: bigint }[]
  >`
    WITH contributor_edits AS (
      SELECT
        d."documentId",
        u AS "userId",
        MAX(d."createdAt") AS "lastEditAt"
      FROM "Documents" d
      CROSS JOIN LATERAL unnest(array_append(d.contributors, d."triggeredBy")) AS u
      WHERE (${docFilter}::text IS NULL OR d."documentId" = ${docFilter})
        AND u IS NOT NULL
        AND u ~* ${UUID_SQL_REGEX}
        AND NOT EXISTS (
          SELECT 1 FROM "DocumentClientAuthor" anon
          WHERE anon."documentId" = d."documentId"
            AND anon."userId" = u
            AND anon."isAnonymous" = true
        )
      GROUP BY d."documentId", u
    ),
    author_fallback AS (
      SELECT
        a."documentId",
        a."userId",
        MAX(a."firstSeenAt") AS "lastEditAt"
      FROM "DocumentClientAuthor" a
      WHERE (${docFilter}::text IS NULL OR a."documentId" = ${docFilter})
        AND a."isAnonymous" = false
        AND a."userId" ~* ${UUID_SQL_REGEX}
      GROUP BY a."documentId", a."userId"
    ),
    merged AS (
      SELECT
        COALESCE(c."documentId", a."documentId") AS "documentId",
        COALESCE(c."userId", a."userId") AS "userId",
        COALESCE(c."lastEditAt", a."lastEditAt") AS "lastEditAt"
      FROM contributor_edits c
      FULL OUTER JOIN author_fallback a
        ON a."documentId" = c."documentId" AND a."userId" = c."userId"
    ),
    scoped AS (
      SELECT merged."documentId", merged."userId", merged."lastEditAt"
      FROM merged
      INNER JOIN "DocumentMetadata" m ON m."documentId" = merged."documentId"
    )
    SELECT
      COUNT(*)::bigint AS candidates,
      COUNT(DISTINCT s."documentId")::bigint AS documents,
      COUNT(*) FILTER (WHERE e."userId" IS NULL)::bigint AS inserts,
      COUNT(*) FILTER (WHERE e."userId" IS NOT NULL AND s."lastEditAt" > e."lastEditAt")::bigint AS updates
    FROM scoped s
    LEFT JOIN "DocumentEditor" e
      ON e."documentId" = s."documentId" AND e."userId" = s."userId"
  `

  const summary: BackfillEditorsSummary = {
    candidates: Number(counts?.candidates ?? 0n),
    documents: Number(counts?.documents ?? 0n),
    inserts: Number(counts?.inserts ?? 0n),
    updates: Number(counts?.updates ?? 0n),
    written: 0
  }

  if (!options.apply || summary.candidates === 0) return summary

  summary.written = await db.$executeRaw`
    WITH contributor_edits AS (
      SELECT
        d."documentId",
        u AS "userId",
        MAX(d."createdAt") AS "lastEditAt"
      FROM "Documents" d
      CROSS JOIN LATERAL unnest(array_append(d.contributors, d."triggeredBy")) AS u
      WHERE (${docFilter}::text IS NULL OR d."documentId" = ${docFilter})
        AND u IS NOT NULL
        AND u ~* ${UUID_SQL_REGEX}
        AND NOT EXISTS (
          SELECT 1 FROM "DocumentClientAuthor" anon
          WHERE anon."documentId" = d."documentId"
            AND anon."userId" = u
            AND anon."isAnonymous" = true
        )
      GROUP BY d."documentId", u
    ),
    author_fallback AS (
      SELECT
        a."documentId",
        a."userId",
        MAX(a."firstSeenAt") AS "lastEditAt"
      FROM "DocumentClientAuthor" a
      WHERE (${docFilter}::text IS NULL OR a."documentId" = ${docFilter})
        AND a."isAnonymous" = false
        AND a."userId" ~* ${UUID_SQL_REGEX}
      GROUP BY a."documentId", a."userId"
    ),
    merged AS (
      SELECT
        COALESCE(c."documentId", a."documentId") AS "documentId",
        COALESCE(c."userId", a."userId") AS "userId",
        COALESCE(c."lastEditAt", a."lastEditAt") AS "lastEditAt"
      FROM contributor_edits c
      FULL OUTER JOIN author_fallback a
        ON a."documentId" = c."documentId" AND a."userId" = c."userId"
    )
    INSERT INTO "DocumentEditor" ("documentId", "userId", "lastEditAt")
    SELECT merged."documentId", merged."userId", merged."lastEditAt"
    FROM merged
    INNER JOIN "DocumentMetadata" m ON m."documentId" = merged."documentId"
    ON CONFLICT ("documentId", "userId")
    DO UPDATE SET "lastEditAt" = GREATEST("DocumentEditor"."lastEditAt", EXCLUDED."lastEditAt")
  `

  return summary
}

if (import.meta.main) {
  const apply = process.argv.includes('--apply')
  try {
    const result = await backfillDocumentEditors(prisma, { apply })
    console.log(
      `DocumentEditor backfill: ${result.candidates} candidates across ${result.documents} documents (${result.inserts} new, ${result.updates} newer).`
    )
    if (!apply) {
      console.log('Dry run. Pass --apply to write rows.')
    } else {
      console.log(`Applied upsert for ${result.written} rows.`)
    }
  } finally {
    await shutdownDatabase()
  }
}
