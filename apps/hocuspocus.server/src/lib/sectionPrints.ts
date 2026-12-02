/**
 * Pure Section-print computation, validation, diffing, attribution, and bounded
 * descending scanner for `history.section`. Imports zero Redis, Prisma, or env
 * values so unit tests load it with no infrastructure configured.
 */

import {
  computeSectionPrints,
  DEFAULT_MAX_PRINT_SECTIONS,
  isUsableTocId,
  PREAMBLE_SECTION_KEY,
  type SectionPrints
} from '@docs.plus/doc-diff'

import { segmentSections } from '../modules/document-changes/domain/segmentSections'
import type { TiptapDocJson } from '../modules/document-content/types'
import { isRecord } from './isRecord'

/** Caps worker print CPU on pathological multi-MB heads; covers the 5.4 MiB prod max cleanly. */
export const MAX_SECTION_PRINT_BYTES = 8 * 1024 * 1024

/** Serialized JSONB ceiling (~1,000 sections × 44 B = 44 KB) so prints never bloat rows. */
export const MAX_SECTION_PRINT_JSON_BYTES = 64 * 1024

/** ~100 s: 60 s maxDebounce + 10 s debounce + ~30 s retries. */
export const LIVE_VISIT_COMMIT_DELAY_MS = 100_000

/** Descending scan page size for `history.section` (`heading-status`). */
export const SECTION_SCAN_PAGE_SIZE = 25

/** Hard cap on scanned version rows per `heading-status` read (8 × 25 = 200). */
export const SECTION_SCAN_MAX_ROWS = 200

/** Runtime guard for stored `Documents.sectionPrints` JSONB. */
export const parseSectionPrints = (raw: unknown): SectionPrints | null => {
  if (!isRecord(raw)) return null
  if (typeof raw.v !== 'string' || raw.v.length === 0) return null
  if (!isRecord(raw.s)) return null

  const s: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.s)) {
    if (typeof value !== 'string' || value.length === 0) return null
    Object.defineProperty(s, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return { v: raw.v, s }
}

export type SectionPrintSkipReason =
  'invalid-doc' | 'byte-cap' | 'section-cap' | 'json-cap' | 'error'

export type ComputeSectionPrintsOutcome =
  { prints: SectionPrints; reason: null } | { prints: null; reason: SectionPrintSkipReason }

const isTiptapDocJson = (value: unknown): value is TiptapDocJson =>
  isRecord(value) && value.type === 'doc' && Array.isArray(value.content)

/**
 * Computes `Documents.sectionPrints` from an already-decoded ProseMirror JSON tree,
 * returning a structured skip reason on decode miss, cap hit, or error so saves never fail.
 */
export const computeDocumentSectionPrintsOutcome = (
  json: unknown,
  snapshotBytes: number,
  options?: { maxBytes?: number; maxSections?: number; maxJsonBytes?: number }
): ComputeSectionPrintsOutcome => {
  const maxBytes = options?.maxBytes ?? MAX_SECTION_PRINT_BYTES
  const maxSections = options?.maxSections ?? DEFAULT_MAX_PRINT_SECTIONS
  const maxJsonBytes = options?.maxJsonBytes ?? MAX_SECTION_PRINT_JSON_BYTES

  if (!isTiptapDocJson(json)) return { prints: null, reason: 'invalid-doc' }
  if (snapshotBytes > maxBytes) return { prints: null, reason: 'byte-cap' }
  try {
    const sections = segmentSections(json)
    const prints = computeSectionPrints(sections, { maxSections })
    if (!prints) return { prints: null, reason: 'section-cap' }
    if (Buffer.byteLength(JSON.stringify(prints)) > maxJsonBytes) {
      return { prints: null, reason: 'json-cap' }
    }
    return { prints, reason: null }
  } catch {
    return { prints: null, reason: 'error' }
  }
}

const collectUnmatchedAnchorHashes = (
  anchorPrints: SectionPrints,
  headPrints: SectionPrints
): Set<string> => {
  const hashes = new Set<string>()
  for (const [key, hash] of Object.entries(anchorPrints.s)) {
    if (key === PREAMBLE_SECTION_KEY) continue
    if (!Object.hasOwn(headPrints.s, key)) {
      hashes.add(hash)
    }
  }
  return hashes
}

/**
 * Re-key check: an identical hash dropped from another Anchor key means only the
 * heading's `toc-id` changed, not its content. Accepts a precomputed hash set for O(N) diffs.
 */
const isRekeyedHash = (
  headHash: string,
  anchorPrints: SectionPrints,
  headPrints: SectionPrints,
  unmatchedAnchorHashes?: ReadonlySet<string>
): boolean => {
  if (unmatchedAnchorHashes) return unmatchedAnchorHashes.has(headHash)
  for (const [key, hash] of Object.entries(anchorPrints.s)) {
    if (key === PREAMBLE_SECTION_KEY) continue
    if (hash === headHash && !Object.hasOwn(headPrints.s, key)) return true
  }
  return false
}

/**
 * Computes changed heading `toc-id`s between Anchor and Head prints.
 * Returns null on form-version mismatch. Excludes Preamble (`PREAMBLE_SECTION_KEY`)
 * and suppresses pure re-keys whose content hash matches an unmatched Anchor entry.
 */
export const diffSectionPrints = (
  anchorPrints: SectionPrints,
  headPrints: SectionPrints
): string[] | null => {
  if (anchorPrints.v !== headPrints.v) return null

  const unmatchedAnchorHashes = collectUnmatchedAnchorHashes(anchorPrints, headPrints)
  const changedTocIds: string[] = []

  for (const [tocId, headHash] of Object.entries(headPrints.s)) {
    if (tocId === PREAMBLE_SECTION_KEY || !isUsableTocId(tocId)) continue

    if (Object.hasOwn(anchorPrints.s, tocId)) {
      if (anchorPrints.s[tocId] !== headHash) {
        changedTocIds.push(tocId)
      }
      continue
    }

    if (!isRekeyedHash(headHash, anchorPrints, headPrints, unmatchedAnchorHashes)) {
      changedTocIds.push(tocId)
    }
  }

  return changedTocIds
}

export interface SectionScanRow {
  version: number
  createdAt: Date
  trigger: string | null
  triggeredBy: string | null
  contributors: string[]
  /** True when `"sectionPrints" IS NOT NULL` on the row; defaults to `printVersion !== null`. */
  hasPrints?: boolean
  /** Null when this version row has no `sectionPrints` stored (e.g., fallback or pre-deploy). */
  printVersion: string | null
  /** This `tocId`'s print string on a printed row, or null when absent/empty on that row. */
  sectionPrint: string | null
}

export interface HeadingStatusResult {
  status: 'changed' | 'unchanged' | 'unknown'
  changedAt?: string
}

/**
 * Section-change attribution predicate:
 * - `api` / `mcp` rows always count as someone else (including the reader's own Connected app).
 * - `revert` / `revert-backup` count unless triggered by the reader with no other contributor.
 * - Any other row with empty contributors (signed-out edit) or another user id counts,
 *   except a row containing the reader committed within `D` after Last left (their own final save).
 */
export const isRowBySomeoneElse = (
  row: Pick<SectionScanRow, 'trigger' | 'triggeredBy' | 'contributors' | 'createdAt'>,
  userId: string,
  lastLeftGraceMs: number
): boolean => {
  if (row.trigger === 'api' || row.trigger === 'mcp') return true

  if (row.trigger === 'revert' || row.trigger === 'revert-backup') {
    if (row.triggeredBy !== userId) return true
    return row.contributors.some((id) => id !== userId)
  }

  if (row.contributors.includes(userId) && row.createdAt.getTime() <= lastLeftGraceMs) {
    return false
  }

  if (row.contributors.length === 0) return true
  return row.contributors.some((id) => id !== userId)
}

/** True when `stepRows` (descending, all `> lowerVersion`) skip any version number. */
const hasVersionGap = (lowerVersion: number, stepRowsDesc: readonly SectionScanRow[]): boolean => {
  for (let i = 0; i < stepRowsDesc.length; i += 1) {
    const nextLower = i + 1 < stepRowsDesc.length ? stepRowsDesc[i + 1].version : lowerVersion
    if (stepRowsDesc[i].version - nextLower > 1) return true
  }
  return false
}

const evaluateStep = (params: {
  lowerVersion: number
  lowerCreatedAt: Date
  lowerPrint: string | null
  upperPrint: string | null
  stepRowsDesc: readonly SectionScanRow[]
  userId: string
  arrivalCutoffMs: number
  lastLeftGraceMs: number
}): { counted: boolean; changedAt?: string } => {
  if (params.upperPrint === params.lowerPrint) return { counted: false }

  let newestEligibleAt: Date | null = null

  for (const row of params.stepRowsDesc) {
    if (row.createdAt.getTime() > params.arrivalCutoffMs) continue
    if (newestEligibleAt === null) newestEligibleAt = row.createdAt
    if (isRowBySomeoneElse(row, params.userId, params.lastLeftGraceMs)) {
      // stepRowsDesc is descending, so the first eligible other-person row is the newest.
      return { counted: true, changedAt: row.createdAt.toISOString() }
    }
  }

  if (hasVersionGap(params.lowerVersion, params.stepRowsDesc)) {
    if (newestEligibleAt !== null) {
      return { counted: true, changedAt: newestEligibleAt.toISOString() }
    }
    if (params.lowerCreatedAt.getTime() <= params.arrivalCutoffMs) {
      return { counted: true }
    }
  }

  return { counted: false }
}

export interface EvaluateHeadingStatusInput {
  tocId: string
  userId: string
  sinceMs: number
  arrivedAtMs: number
  anchor: { version: number; createdAt: Date; sectionPrints: unknown } | null
  head: { version: number; createdAt: Date; sectionPrints: unknown } | null
  /** Fetches up to `limit` rows with `version > anchorVersion && version <= maxVersion` DESC. */
  fetchPageDesc: (maxVersion: number, limit: number) => Promise<SectionScanRow[]>
  pageSize?: number
  maxRows?: number
}

/**
 * Evaluates Heading chat `Section change line` status using the 2-end fast path
 * (including RFC re-key dedupe) followed by a bounded 25-row DESC scan (max 200 rows)
 * that stops at the first counted other-person change.
 */
export const evaluateHeadingStatus = async (
  input: EvaluateHeadingStatusInput
): Promise<HeadingStatusResult> => {
  const { tocId, userId, sinceMs, arrivedAtMs, anchor, head } = input
  if (!anchor || !head) return { status: 'unknown' }
  if (anchor.version >= head.version) return { status: 'unchanged' }

  const anchorPrints = parseSectionPrints(anchor.sectionPrints)
  const headPrints = parseSectionPrints(head.sectionPrints)
  if (!anchorPrints || !headPrints) return { status: 'unknown' }
  if (anchorPrints.v !== headPrints.v) return { status: 'unknown' }

  if (!Object.hasOwn(headPrints.s, tocId)) return { status: 'unknown' }
  const headPrint = headPrints.s[tocId]
  const formVersion = headPrints.v

  const anchorPrint = Object.hasOwn(anchorPrints.s, tocId) ? anchorPrints.s[tocId] : null
  if (anchorPrint === null) {
    if (isRekeyedHash(headPrint, anchorPrints, headPrints)) {
      return { status: 'unchanged' }
    }
  } else if (anchorPrint === headPrint) {
    return { status: 'unchanged' }
  }

  const pageSize = input.pageSize ?? SECTION_SCAN_PAGE_SIZE
  const maxRows = input.maxRows ?? SECTION_SCAN_MAX_ROWS
  const arrivalCutoffMs = arrivedAtMs + LIVE_VISIT_COMMIT_DELAY_MS
  const lastLeftGraceMs = Math.min(sinceMs, arrivedAtMs) + LIVE_VISIT_COMMIT_DELAY_MS

  let cursorMaxVersion = head.version
  let scanned = 0
  let initialized = false
  let upperPrint: string | null = headPrint
  let stepRowsDesc: SectionScanRow[] = []

  const closeAgainstAnchor = (): HeadingStatusResult => {
    const finalStep = evaluateStep({
      lowerVersion: anchor.version,
      lowerCreatedAt: anchor.createdAt,
      lowerPrint: anchorPrint,
      upperPrint,
      stepRowsDesc,
      userId,
      arrivalCutoffMs,
      lastLeftGraceMs
    })
    if (finalStep.counted) {
      return {
        status: 'changed',
        ...(finalStep.changedAt ? { changedAt: finalStep.changedAt } : {})
      }
    }
    return { status: 'unchanged' }
  }

  while (scanned < maxRows) {
    const remaining = maxRows - scanned
    const take = Math.min(pageSize, remaining)
    const page = await input.fetchPageDesc(cursorMaxVersion, take)
    if (page.length === 0) {
      if (!initialized) return { status: 'unknown' }
      return closeAgainstAnchor()
    }

    for (const row of page) {
      const rowHasPrints = row.hasPrints ?? row.printVersion !== null
      if (!initialized) {
        if (row.version !== head.version || !rowHasPrints || row.printVersion !== formVersion) {
          return { status: 'unknown' }
        }
        initialized = true
        upperPrint = row.sectionPrint ?? null
        stepRowsDesc = [row]
        continue
      }

      if (rowHasPrints) {
        if (row.printVersion !== formVersion) return { status: 'unknown' }

        const lowerPrint = row.sectionPrint ?? null
        const step = evaluateStep({
          lowerVersion: row.version,
          lowerCreatedAt: row.createdAt,
          lowerPrint,
          upperPrint,
          stepRowsDesc,
          userId,
          arrivalCutoffMs,
          lastLeftGraceMs
        })
        if (step.counted) {
          return {
            status: 'changed',
            ...(step.changedAt ? { changedAt: step.changedAt } : {})
          }
        }

        upperPrint = lowerPrint
        stepRowsDesc = [row]
      } else {
        stepRowsDesc.push(row)
      }
    }

    scanned += page.length
    const oldestInPage = page[page.length - 1]
    cursorMaxVersion = oldestInPage.version - 1

    if (page.length < take || cursorMaxVersion <= anchor.version) {
      return closeAgainstAnchor()
    }
  }

  // Hit the 200-row cap before reaching anchor. If the oldest printed row we reached
  // still differs from anchorPrint, an uninspected earlier change exists: report changed
  // with no timestamp.
  if (upperPrint !== anchorPrint) {
    return { status: 'changed' }
  }
  return { status: 'unchanged' }
}
