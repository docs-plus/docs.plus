import { isRekeyedSectionPrint, parseSectionPrints } from '@docs.plus/doc-diff'

import {
  type EvaluateHeadingStatusInput,
  type HeadingStatusResult,
  LIVE_VISIT_COMMIT_DELAY_MS,
  SECTION_SCAN_MAX_ROWS,
  SECTION_SCAN_PAGE_SIZE,
  type SectionScanRow
} from './historySectionTypes'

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
function hasVersionGap(lowerVersion: number, stepRowsDesc: readonly SectionScanRow[]): boolean {
  for (let i = 0; i < stepRowsDesc.length; i += 1) {
    const nextLower = i + 1 < stepRowsDesc.length ? stepRowsDesc[i + 1].version : lowerVersion
    if (stepRowsDesc[i].version - nextLower > 1) return true
  }
  return false
}

function evaluateStep(params: {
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
      if (!row.hasPrints) {
        stepRowsDesc.push(row)
        continue
      }
      if (row.printVersion !== formVersion) return { status: 'unknown' }
      const lowerPrint = row.sectionPrint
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
    }

    scanned += page.length
    cursorMaxVersion = page[page.length - 1].version - 1
    if (page.length < take || cursorMaxVersion <= anchor.version) return closeAgainstAnchor()
  }

  return upperPrint !== anchorPrint ? { status: 'changed' } : { status: 'unchanged' }
}
