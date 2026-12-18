/**
 * Post-commit snapshot projection (`cardData`, `DocumentGridPreview`, `Documents.sectionPrints`).
 * Zero Redis, BullMQ, or top-level `prisma` imports so unit tests load it with no infrastructure.
 */

import {
  computeSectionPrints,
  DEFAULT_MAX_PRINT_SECTIONS,
  type SectionPrints,
  segmentSections
} from '@docs.plus/doc-diff'
import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import { cardDataFromPmJson } from '../modules/social-card/domain/extract'
import { EMPTY_DOCUMENT_GRID_PREVIEW, previewFromPmJson } from './documentGridPreview'
import { isRecord } from './isRecord'
import { type CardDataWriteOutcome, socialCardDataWritesTotal } from './metrics/worker'
import { ydocToPmJson } from './nested-flat-migration'

/** Caps worker print CPU on pathological multi-MB heads; covers the 5.4 MiB prod max cleanly. */
export const MAX_SECTION_PRINT_BYTES = 8 * 1024 * 1024

/** Serialized JSONB ceiling (~1,000 sections x 44 B = 44 KB) so prints never bloat rows. */
export const MAX_SECTION_PRINT_JSON_BYTES = 64 * 1024

export type SectionPrintSkipReason =
  'invalid-doc' | 'byte-cap' | 'section-cap' | 'json-cap' | 'error'

export type ComputeSectionPrintsOutcome =
  | { prints: SectionPrints; printsJson: string; reason: null }
  | { prints: null; reason: SectionPrintSkipReason }

export interface ExtractedSnapshotProjection {
  /** Compact JSON string, or `null` on decode/extract failure (fail-closed Social card). */
  cardPayload: string | null
  /** Compact JSON string; always non-null (`EMPTY_DOCUMENT_GRID_PREVIEW` on decode/extract failure). */
  previewPayload: string
  /** Compact JSON string, or `null` when skipped/capped/undecodable (`Documents.sectionPrints`). */
  printsPayload: string | null
  printsSkipReason: SectionPrintSkipReason | 'decode-failed' | null
  decodeOk: boolean
}

export interface SnapshotProjectionResult {
  /** True ONLY when both prior and new `Documents.sectionPrints` are non-null and JSONB-equal. */
  sectionPrintsUnchanged: boolean
  metadataUpdated: boolean
  cardOutcome: CardDataWriteOutcome
}

export type ProjectionPrismaClient = Pick<PrismaClient, '$executeRaw' | '$queryRaw'>

const isTiptapDocJson = (value: unknown): value is { type: 'doc'; content: unknown[] } =>
  isRecord(value) && value.type === 'doc' && Array.isArray(value.content)

/**
 * Computes `Documents.sectionPrints` from an already-decoded ProseMirror JSON tree,
 * returning a structured skip reason on decode miss, cap hit, or error so saves never fail.
 */
export function computeDocumentSectionPrintsOutcome(
  json: unknown,
  snapshotBytes: number,
  options?: { maxBytes?: number; maxSections?: number; maxJsonBytes?: number }
): ComputeSectionPrintsOutcome {
  const maxBytes = options?.maxBytes ?? MAX_SECTION_PRINT_BYTES
  const maxSections = options?.maxSections ?? DEFAULT_MAX_PRINT_SECTIONS
  const maxJsonBytes = options?.maxJsonBytes ?? MAX_SECTION_PRINT_JSON_BYTES

  if (!isTiptapDocJson(json)) return { prints: null, reason: 'invalid-doc' }
  if (snapshotBytes > maxBytes) return { prints: null, reason: 'byte-cap' }
  try {
    const sections = segmentSections(json, { includeText: false })
    const prints = computeSectionPrints(sections, { maxSections })
    if (!prints) return { prints: null, reason: 'section-cap' }
    const printsJson = JSON.stringify(prints)
    if (Buffer.byteLength(printsJson) > maxJsonBytes) {
      return { prints: null, reason: 'json-cap' }
    }
    return { prints, printsJson, reason: null }
  } catch {
    return { prints: null, reason: 'error' }
  }
}

/**
 * Pure synchronous extraction from one Y.Doc decode (or pre-decoded JSON).
 * Runs inside `largeDecodeGate` so the decoded JSON tree drops before SQL runs.
 */
export function extractSnapshotProjection(input: {
  documentId: string
  versionData?: Uint8Array
  json?: unknown
  snapshotBytes?: number
  logger?: Pick<Logger, 'warn' | 'debug'>
}): ExtractedSnapshotProjection {
  let json: unknown = null
  let decodeOk = false
  let snapshotBytes = input.snapshotBytes ?? input.versionData?.byteLength ?? 0

  if (input.json !== undefined) {
    json = input.json
    decodeOk = input.json !== null
  } else if (input.versionData !== undefined) {
    const decoded = ydocToPmJson(input.versionData)
    decodeOk = decoded.ok
    json = decoded.ok ? decoded.json : null
    snapshotBytes = input.snapshotBytes ?? input.versionData.byteLength
  }

  let cardPayload: string | null = null
  if (json !== null) {
    try {
      cardPayload = JSON.stringify(cardDataFromPmJson(json))
    } catch (err) {
      input.logger?.warn(
        { err, documentId: input.documentId },
        'Failed to extract social card data'
      )
    }
  }

  let previewPayload = JSON.stringify(EMPTY_DOCUMENT_GRID_PREVIEW)
  if (json !== null) {
    try {
      previewPayload = JSON.stringify(previewFromPmJson(json, { documentId: input.documentId }))
    } catch (err) {
      input.logger?.warn(
        { err, documentId: input.documentId },
        'Failed to extract document grid preview'
      )
    }
  }

  let printsPayload: string | null = null
  let printsSkipReason: SectionPrintSkipReason | 'decode-failed' | null = null
  if (!decodeOk) {
    printsSkipReason = 'decode-failed'
  } else {
    const printOutcome = computeDocumentSectionPrintsOutcome(json, snapshotBytes)
    if (printOutcome.prints) {
      printsPayload = printOutcome.printsJson
    } else {
      printsSkipReason = printOutcome.reason
    }
  }

  return {
    cardPayload,
    previewPayload,
    printsPayload,
    printsSkipReason,
    decodeOk
  }
}

/**
 * Single head-guarded `DocumentMetadata` UPDATE (`cardData`, plus `preview` when provided).
 * Uses `CAST($1::text AS jsonb)` (null-safe OID) and `FOR NO KEY UPDATE OF dm` (EPQ-safe and
 * non-blocking against `Documents` FK checks). Raw SQL avoids bumping `@updatedAt`.
 */
export async function writeHeadMetadataProjection(
  prisma: ProjectionPrismaClient,
  args: {
    documentId: string
    version: number
    cardPayload: string | null
    /** Omit on card-only backfills (`backfill-card-data.ts`) to leave `preview` untouched. */
    previewPayload?: string
  }
): Promise<{ updated: boolean; cardChanged: boolean }> {
  const { documentId, version, cardPayload, previewPayload } = args
  const hasPreview = previewPayload !== undefined
  const rows = await prisma.$queryRaw<{ cardChanged: boolean }[]>`
    WITH next_vals(card_data, preview_data, has_preview) AS (
      VALUES (
        CAST(${cardPayload}::text AS jsonb),
        CAST(${previewPayload ?? null}::text AS jsonb),
        ${hasPreview}::boolean
      )
    ),
    target AS (
      SELECT
        dm.id,
        dm."cardData" AS old_card,
        nv.card_data,
        CASE WHEN nv.has_preview THEN nv.preview_data ELSE dm.preview END AS next_preview
      FROM "DocumentMetadata" dm
      CROSS JOIN next_vals nv
      WHERE dm."documentId" = ${documentId}
        AND (
          dm."cardData" IS DISTINCT FROM nv.card_data
          OR (nv.has_preview AND dm.preview IS DISTINCT FROM nv.preview_data)
        )
        AND (
          SELECT d.version
          FROM "Documents" d
          WHERE d."documentId" = ${documentId}
          ORDER BY d.version DESC
          LIMIT 1
        ) = ${version}::int4
      FOR NO KEY UPDATE OF dm
    )
    UPDATE "DocumentMetadata" dm
    SET
      "cardData" = target.card_data,
      preview = target.next_preview
    FROM target
    WHERE dm.id = target.id
    RETURNING
      (target.old_card IS DISTINCT FROM dm."cardData") AS "cardChanged"
  `
  return {
    updated: rows.length > 0,
    cardChanged: rows[0]?.cardChanged === true
  }
}

/**
 * Runs the head-guarded `DocumentMetadata` UPDATE and `Documents.sectionPrints` CTE
 * in parallel (`Promise.all`) with isolated failure domains. Never throws.
 */
export async function persistSnapshotProjection(
  prisma: ProjectionPrismaClient,
  input: {
    documentId: string
    version: number
    extracted: ExtractedSnapshotProjection
    writeSectionPrints?: boolean
  },
  logger?: Pick<Logger, 'warn' | 'debug'>
): Promise<SnapshotProjectionResult> {
  const { documentId, version, extracted } = input
  const shouldWritePrints = input.writeSectionPrints ?? true

  const writeMetadata = async (): Promise<{
    updated: boolean
    cardOutcome: CardDataWriteOutcome
  }> => {
    try {
      const { updated, cardChanged } = await writeHeadMetadataProjection(prisma, {
        documentId,
        version,
        cardPayload: extracted.cardPayload,
        previewPayload: extracted.previewPayload
      })
      const cardOutcome: CardDataWriteOutcome =
        extracted.cardPayload === null ? 'nulled' : cardChanged ? 'ok' : 'skipped'
      socialCardDataWritesTotal.inc({ outcome: cardOutcome })
      return { updated, cardOutcome }
    } catch (err) {
      logger?.warn({ err, documentId, version }, 'Failed to write head metadata projection')
      try {
        const fallback = await writeHeadMetadataProjection(prisma, {
          documentId,
          version,
          cardPayload: null,
          previewPayload: JSON.stringify(EMPTY_DOCUMENT_GRID_PREVIEW)
        })
        socialCardDataWritesTotal.inc({ outcome: 'nulled' })
        return { updated: fallback.updated, cardOutcome: 'nulled' }
      } catch {
        socialCardDataWritesTotal.inc({ outcome: 'failed' })
        return { updated: false, cardOutcome: 'failed' }
      }
    }
  }

  const writePrints = async (): Promise<boolean> => {
    if (!shouldWritePrints) return false
    if (extracted.printsPayload === null) {
      logger?.debug(
        { documentId, version, reason: extracted.printsSkipReason },
        'Skipped document sectionPrints write'
      )
      return false
    }
    try {
      const rows = await prisma.$queryRaw<{ unchanged: boolean }[]>`
        WITH prev AS (
          SELECT "sectionPrints"
          FROM "Documents"
          WHERE "documentId" = ${documentId} AND version < ${version}::int4
          ORDER BY version DESC
          LIMIT 1
        ),
        updated AS (
          UPDATE "Documents"
          SET "sectionPrints" = CAST(${extracted.printsPayload}::text AS jsonb)
          WHERE "documentId" = ${documentId} AND version = ${version}::int4
          RETURNING "sectionPrints"
        )
        SELECT (
          (SELECT "sectionPrints" FROM prev) IS NOT NULL
          AND (SELECT "sectionPrints" FROM updated) IS NOT NULL
          AND (SELECT "sectionPrints" FROM prev) = (SELECT "sectionPrints" FROM updated)
        ) AS unchanged
      `
      return rows[0]?.unchanged === true
    } catch (err) {
      logger?.warn({ err, documentId, version }, 'Failed to persist document sectionPrints')
      return false
    }
  }

  const [meta, sectionPrintsUnchanged] = await Promise.all([writeMetadata(), writePrints()])
  return {
    sectionPrintsUnchanged,
    metadataUpdated: meta.updated,
    cardOutcome: meta.cardOutcome
  }
}
