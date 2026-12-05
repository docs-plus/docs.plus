/**
 * Pure section-change types, fallback builders, attribution rules, and head-seeded
 * descending scan for `history.section`. Zero infra imports.
 */

import { isRekeyedSectionPrint, isUsableTocId, parseSectionPrints } from '@docs.plus/doc-diff'

/** ~100 s: 60 s maxDebounce + 10 s debounce + ~30 s retries. */
export const LIVE_VISIT_COMMIT_DELAY_MS = 100_000

/** Descending scan page size for `history.section` (`heading-status`). */
export const SECTION_SCAN_PAGE_SIZE = 25

/** Hard cap on scanned version rows per `heading-status` read (8 x 25 = 200). */
export const SECTION_SCAN_MAX_ROWS = 200

export type HistorySectionChangedTocRequest = {
  mode: 'changed-toc'
  documentId: string
  since?: string
}

export type HistorySectionHeadingStatusRequest = {
  mode: 'heading-status'
  documentId: string
  tocId?: string
  since?: string
}

export type HistorySectionRequest =
  HistorySectionChangedTocRequest | HistorySectionHeadingStatusRequest

export type HistorySectionChangedTocReply = {
  mode: 'changed-toc'
  changedTocIds: string[]
  anchorVersion: number | null
  headVersion: number | null
  degraded?: true
}

export type HistorySectionHeadingStatusReply = {
  mode: 'heading-status'
  tocId: string
  status: 'changed' | 'unchanged' | 'unknown'
  changedAt?: string
}

export type HistorySectionReply = HistorySectionChangedTocReply | HistorySectionHeadingStatusReply

export interface HistorySectionContext {
  connection: object
  userId: string | null
  arrivedAt: number | null
  enabled: boolean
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

export interface EvaluateHeadingStatusInput {
  tocId: string
  userId: string
  sinceMs: number
  arrivedAtMs: number
  anchor: { version: number; createdAt: Date; sectionPrints: unknown }
  head: {
    version: number
    createdAt: Date
    trigger: string | null
    triggeredBy: string | null
    contributors: string[]
    sectionPrints: unknown
  }
  fetchPageDesc: (maxVersion: number, limit: number) => Promise<SectionScanRow[]>
  pageSize?: number
  maxRows?: number
}

export const degradedTocReply = (
  anchorVersion: number | null = null,
  headVersion: number | null = null
): HistorySectionChangedTocReply => ({
  mode: 'changed-toc',
  changedTocIds: [],
  anchorVersion,
  headVersion,
  degraded: true
})

export const unknownHeadingReply = (tocId: string): HistorySectionHeadingStatusReply => ({
  mode: 'heading-status',
  tocId,
  status: 'unknown'
})

export function sectionFallbackReply(
  mode: HistorySectionRequest['mode'],
  rawTocId?: string
): HistorySectionReply {
  return mode === 'changed-toc'
    ? degradedTocReply()
    : unknownHeadingReply(isUsableTocId(rawTocId) ? rawTocId : '')
}

export interface SectionReadLimiter {
  tryAcquire: (connectionKey: object) => (() => void) | null
  inFlightCount: () => number
}

/** Bounds `history.section` DB concurrency to 1/connection and 2/process. */
export function createSectionReadLimiter(
  maxPerConnection = 1,
  maxPerProcess = 2
): SectionReadLimiter {
  const perConnection = new WeakMap<object, number>()
  let inFlight = 0

  return {
    tryAcquire(connectionKey: object) {
      if (inFlight >= maxPerProcess) return null
      const connCount = perConnection.get(connectionKey) ?? 0
      if (connCount >= maxPerConnection) return null

      inFlight += 1
      perConnection.set(connectionKey, connCount + 1)

      let released = false
      return () => {
        if (released) return
        released = true
        inFlight = Math.max(0, inFlight - 1)
        const current = perConnection.get(connectionKey) ?? 0
        if (current <= 1) perConnection.delete(connectionKey)
        else perConnection.set(connectionKey, current - 1)
      }
    },
    inFlightCount: () => inFlight
  }
}

/**
 * Section-change attribution predicate:
 * `api`/`mcp` always count as someone else; `revert`/`revert-backup` count unless triggered
 * solely by the reader; other rows count unless committed by the reader within `D` of Last left.
 */
export function isRowBySomeoneElse(
  row: Pick<SectionScanRow, 'trigger' | 'triggeredBy' | 'contributors' | 'createdAt'>,
  userId: string,
  lastLeftGraceMs: number
): boolean {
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

/** True when `stepRowsDesc` (descending, all `> lowerVersion`) skip any version number. */
export function hasVersionGap(
  lowerVersion: number,
  stepRowsDesc: readonly SectionScanRow[]
): boolean {
  for (let i = 0; i < stepRowsDesc.length; i += 1) {
    const nextLower = i + 1 < stepRowsDesc.length ? stepRowsDesc[i + 1].version : lowerVersion
    if (stepRowsDesc[i].version - nextLower > 1) return true
  }
  return false
}

export function evaluateStep(params: {
  lowerVersion: number
  lowerCreatedAt: Date
  lowerPrint: string | null
  upperPrint: string | null
  stepRowsDesc: readonly SectionScanRow[]
  userId: string
  arrivalCutoffMs: number
  lastLeftGraceMs: number
}): { counted: boolean; changedAt?: string } {
  if (params.upperPrint === params.lowerPrint) return { counted: false }

  let newestEligibleAt: Date | null = null

  for (const row of params.stepRowsDesc) {
    if (row.createdAt.getTime() > params.arrivalCutoffMs) continue
    if (newestEligibleAt === null) newestEligibleAt = row.createdAt
    if (isRowBySomeoneElse(row, params.userId, params.lastLeftGraceMs)) {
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

/**
 * Head-seeded evaluation of Heading chat `Section change line` status.
 * Seeds `headRow` directly so `head === anchor + 1` completes in 0 scan RTTs,
 * while preserving 25-row DESC pagination (max 200 rows) and retention-gap detection.
 */
export async function evaluateHeadingStatus(
  input: EvaluateHeadingStatusInput
): Promise<HeadingStatusResult> {
  const { tocId, userId, sinceMs, arrivedAtMs, anchor, head } = input
  if (anchor.version >= head.version) return { status: 'unchanged' }

  const anchorPrints = parseSectionPrints(anchor.sectionPrints)
  const headPrints = parseSectionPrints(head.sectionPrints)
  if (!anchorPrints || !headPrints || anchorPrints.v !== headPrints.v) {
    return { status: 'unknown' }
  }

  if (!Object.hasOwn(headPrints.s, tocId)) return { status: 'unknown' }
  const headPrint = headPrints.s[tocId]
  const formVersion = headPrints.v
  const anchorPrint = Object.hasOwn(anchorPrints.s, tocId) ? anchorPrints.s[tocId] : null

  if (anchorPrint === null) {
    if (isRekeyedSectionPrint(headPrint, anchorPrints, headPrints)) return { status: 'unchanged' }
  } else if (anchorPrint === headPrint) {
    return { status: 'unchanged' }
  }

  const pageSize = input.pageSize ?? SECTION_SCAN_PAGE_SIZE
  const maxRows = input.maxRows ?? SECTION_SCAN_MAX_ROWS
  const arrivalCutoffMs = arrivedAtMs + LIVE_VISIT_COMMIT_DELAY_MS
  const lastLeftGraceMs = Math.min(sinceMs, arrivedAtMs) + LIVE_VISIT_COMMIT_DELAY_MS

  const headRow: SectionScanRow = {
    version: head.version,
    createdAt: head.createdAt,
    trigger: head.trigger,
    triggeredBy: head.triggeredBy,
    contributors: head.contributors,
    hasPrints: true,
    printVersion: formVersion,
    sectionPrint: headPrint
  }

  let cursorMaxVersion = head.version - 1
  let scanned = 0
  let upperPrint: string | null = headPrint
  let stepRowsDesc: SectionScanRow[] = [headRow]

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
    return finalStep.counted
      ? { status: 'changed', ...(finalStep.changedAt ? { changedAt: finalStep.changedAt } : {}) }
      : { status: 'unchanged' }
  }

  // Single save since Last left (`head.version === anchor.version + 1`): 0 scan RTTs.
  if (cursorMaxVersion <= anchor.version) return closeAgainstAnchor()

  while (scanned < maxRows) {
    const take = Math.min(pageSize, maxRows - scanned)
    const page = await input.fetchPageDesc(cursorMaxVersion, take)
    if (page.length === 0) return closeAgainstAnchor()

    for (const row of page) {
      const rowHasPrints = row.hasPrints ?? row.printVersion !== null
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
          return { status: 'changed', ...(step.changedAt ? { changedAt: step.changedAt } : {}) }
        }
        upperPrint = lowerPrint
        stepRowsDesc = [row]
      } else {
        stepRowsDesc.push(row)
      }
    }

    scanned += page.length
    cursorMaxVersion = page[page.length - 1].version - 1
    if (page.length < take || cursorMaxVersion <= anchor.version) return closeAgainstAnchor()
  }

  return upperPrint !== anchorPrint ? { status: 'changed' } : { status: 'unchanged' }
}
