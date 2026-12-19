import {
  type BirthRekeyCheck,
  type EvaluateSectionTimelineInput,
  type RawHistorySectionTimelineReply,
  type RawSectionTimelineEntry,
  SECTION_TIMELINE_PAGE_SIZE,
  type SectionSuggestedCompare,
  type SectionTimelineAnchorRow,
  type SectionTimelineChangeKind,
  type SectionTimelineCoverage,
  type SectionTimelineEntry,
  type SectionTimelineScanRow
} from './historySectionTypes'

interface BirthCandidate {
  readonly index: number
  readonly lowerVersion: number
  readonly upperVersion: number
  readonly upperPrint: string
}

interface WalkTimelineResult {
  entries: RawSectionTimelineEntry[]
  oldestBirth: BirthCandidate | null
  oldestTrackedVersion: number
  coverage: SectionTimelineCoverage
  hasMoreOlder: boolean
  nextBeforeVersion: number | null
}

type FormVersionResult =
  { ok: true; formVersion: string } | { ok: false; coverage: SectionTimelineCoverage }

export const toTimelineAnchorRow = (row: SectionTimelineScanRow): SectionTimelineAnchorRow => ({
  version: row.version,
  createdAtMs: row.createdAt.getTime(),
  hasPrints: row.hasPrints,
  printVersion: row.printVersion,
  sectionPrint: row.sectionPrint
})

export function needsAnchorBirthRekeyCheck(params: {
  headVersion: number | null
  headPrint: string | null
  formVersion: string | null
  anchor: SectionTimelineAnchorRow | null
}): params is {
  headVersion: number
  headPrint: string
  formVersion: string
  anchor: SectionTimelineAnchorRow
} {
  return (
    params.headVersion !== null &&
    params.headPrint !== null &&
    params.formVersion !== null &&
    params.anchor !== null &&
    params.anchor.version < params.headVersion &&
    params.anchor.hasPrints &&
    params.anchor.printVersion === params.formVersion &&
    params.anchor.sectionPrint === null
  )
}

/**
 * Resolves `Anchor(since)` from an in-memory `version DESC` row window matching
 * `resolveDocumentAnchor(..., { fallbackToOldest: true })` tie-breaking:
 * newest row with `createdAt <= sinceMs` (`createdAt DESC, version DESC`),
 * else oldest surviving row (`createdAt ASC, version ASC`) when `windowComplete` is true.
 * Returns null when `sinceMs` predates a truncated window so the caller can issue a 1-row fallback.
 */
export function resolveAnchorFromWindow(
  rows: readonly SectionTimelineAnchorRow[],
  sinceMs: number,
  windowComplete: boolean
): SectionTimelineAnchorRow | null {
  if (rows.length === 0 || !Number.isFinite(sinceMs)) return null

  let exact: SectionTimelineAnchorRow | null = null
  for (const row of rows) {
    if (row.createdAtMs > sinceMs) continue
    if (
      exact === null ||
      row.createdAtMs > exact.createdAtMs ||
      (row.createdAtMs === exact.createdAtMs && row.version > exact.version)
    ) {
      exact = row
    }
  }
  if (exact !== null) return exact

  if (!windowComplete) return null

  let oldest = rows[0]
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i]
    if (
      row.createdAtMs < oldest.createdAtMs ||
      (row.createdAtMs === oldest.createdAtMs && row.version < oldest.version)
    ) {
      oldest = row
    }
  }
  return oldest
}

/**
 * Computes the 3-tier smart auto-compare baseline for page 1 (`beforeVersion == null`).
 * Invariant: `targetVersion` is ALWAYS `headVersion` and `lastEditContributors` is NEVER included.
 */
export function computeSuggestedCompare(params: {
  headVersion: number | null
  headPrint: string | null
  formVersion: string | null
  entries: readonly Pick<SectionTimelineEntry, 'version' | 'beforeVersion' | 'createdAt'>[]
  anchor: SectionTimelineAnchorRow | null
  anchorBirthRekeyed: boolean
}): SectionSuggestedCompare {
  const { headVersion, headPrint, formVersion, entries, anchor, anchorBirthRekeyed } = params
  if (headVersion === null || !formVersion) {
    return { baseVersion: null, targetVersion: headVersion, reason: 'none' }
  }

  if (
    anchor !== null &&
    anchor.version < headVersion &&
    anchor.hasPrints &&
    anchor.printVersion === formVersion &&
    anchor.sectionPrint !== headPrint &&
    !(anchor.sectionPrint === null && headPrint !== null && anchorBirthRekeyed)
  ) {
    return { baseVersion: anchor.version, targetVersion: headVersion, reason: 'since-changed' }
  }

  const newestComparable = entries.find((entry) => entry.beforeVersion !== null)
  if (newestComparable?.beforeVersion != null) {
    return {
      baseVersion: newestComparable.beforeVersion,
      targetVersion: headVersion,
      reason: 'last-section-edit',
      lastEditVersion: newestComparable.version,
      lastEditAt: newestComparable.createdAt
    }
  }

  return { baseVersion: null, targetVersion: headVersion, reason: 'none' }
}

function resolveTimelineFormVersion(
  input: Pick<
    EvaluateSectionTimelineInput,
    'beforeVersion' | 'headHasPrints' | 'expectedPrintVersion'
  >,
  topRow: SectionTimelineScanRow
): FormVersionResult {
  if (input.beforeVersion == null) {
    if (!topRow.hasPrints) return { ok: false, coverage: 'unprinted' }
    if (!topRow.printVersion) return { ok: false, coverage: 'format-mismatch' }
    const formVersion = input.expectedPrintVersion ?? topRow.printVersion
    return topRow.printVersion === formVersion
      ? { ok: true, formVersion }
      : { ok: false, coverage: 'format-mismatch' }
  }

  if (input.headHasPrints === false) return { ok: false, coverage: 'unprinted' }
  if (input.headHasPrints === true && !input.expectedPrintVersion) {
    return { ok: false, coverage: 'format-mismatch' }
  }
  if (input.headHasPrints === undefined && input.expectedPrintVersion === null) {
    return { ok: false, coverage: 'unprinted' }
  }
  if (!topRow.hasPrints) return { ok: false, coverage: 'partial-unprinted' }
  const expected = input.expectedPrintVersion ?? topRow.printVersion
  return expected && topRow.printVersion === expected
    ? { ok: true, formVersion: expected }
    : { ok: false, coverage: 'format-mismatch' }
}

function walkTimelineRows(
  rows: readonly SectionTimelineScanRow[],
  formVersion: string,
  pageSize: number
): WalkTimelineResult {
  let upperPrinted = rows[0]
  let oldestTrackedVersion = upperPrinted.version
  let coverage: SectionTimelineCoverage = 'complete'
  let bridgedNullCount = 0
  let stoppedEarly = false
  let oldestBirth: BirthCandidate | null = null
  const entries: RawSectionTimelineEntry[] = []

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i]
    if (!row.hasPrints) {
      bridgedNullCount += 1
      continue
    }
    if (row.printVersion !== formVersion) {
      coverage = 'format-mismatch'
      stoppedEarly = true
      bridgedNullCount = 0
      break
    }

    const upperPrint = upperPrinted.sectionPrint
    const lowerPrint = row.sectionPrint
    if (lowerPrint !== upperPrint) {
      let changeKind: SectionTimelineChangeKind
      if (bridgedNullCount > 0) {
        changeKind = 'gap'
      } else if (lowerPrint === null && upperPrint !== null) {
        changeKind = 'added'
        oldestBirth = {
          index: entries.length,
          lowerVersion: row.version,
          upperVersion: upperPrinted.version,
          upperPrint
        }
      } else if (upperPrint === null) {
        changeKind = 'removed'
      } else {
        changeKind = 'edited'
      }

      entries.push({
        version: upperPrinted.version,
        beforeVersion: row.version,
        createdAt: upperPrinted.createdAt.toISOString(),
        commitMessage: upperPrinted.commitMessage,
        trigger: upperPrinted.trigger,
        triggeredBy: upperPrinted.triggeredBy,
        viaApp: upperPrinted.viaApp ?? null,
        contributors: upperPrinted.contributors,
        changeKind
      })
    }

    upperPrinted = row
    oldestTrackedVersion = row.version
    bridgedNullCount = 0
  }

  let boundaryNullDeferred = false
  if (bridgedNullCount > 0) {
    // Defer an isolated boundary `NULL` to page 2 (`WHERE version < upperPrinted + 1`)
    // instead of prematurely truncating pagination as `partial-unprinted`.
    if (
      rows.length > pageSize &&
      upperPrinted.version < rows[0].version &&
      rows[pageSize].version > 1
    ) {
      boundaryNullDeferred = true
    } else {
      coverage = 'partial-unprinted'
      stoppedEarly = true
    }
  }

  // Versions are 1-indexed (`Documents.version >= 1`), so a comparator row at version 1
  // already covers the entire document without forcing an empty follow-up page.
  const hasMoreOlder =
    boundaryNullDeferred || (!stoppedEarly && rows.length > pageSize && rows[pageSize].version > 1)
  const nextBeforeVersion = hasMoreOlder
    ? boundaryNullDeferred
      ? upperPrinted.version + 1
      : rows[pageSize - 1].version
    : null

  return { entries, oldestBirth, oldestTrackedVersion, coverage, hasMoreOlder, nextBeforeVersion }
}

async function applyBirthRekeyCheck(params: {
  entries: RawSectionTimelineEntry[]
  oldestBirth: BirthCandidate | null
  anchorCheck: { lowerVersion: number; upperVersion: number; upperPrint: string } | null
  isBirthRekeyed?: BirthRekeyCheck
  onOldestBirthUnverified?: () => void
}): Promise<boolean> {
  const { entries, oldestBirth, anchorCheck, isBirthRekeyed, onOldestBirthUnverified } = params
  const check = (arg: { lowerVersion: number; upperVersion: number; upperPrint: string }) =>
    isBirthRekeyed ? isBirthRekeyed(arg) : Promise.resolve(false)

  if (
    oldestBirth &&
    (!anchorCheck ||
      (anchorCheck.lowerVersion <= oldestBirth.lowerVersion &&
        oldestBirth.upperPrint !== anchorCheck.upperPrint))
  ) {
    const { lowerVersion, upperVersion, upperPrint } = oldestBirth
    if (await check({ lowerVersion, upperVersion, upperPrint })) {
      entries.splice(oldestBirth.index, 1)
    }
    return false
  }
  if (!anchorCheck) return false

  const rekeyed = await check(anchorCheck)
  if (!oldestBirth) return rekeyed
  if (
    oldestBirth.lowerVersion === anchorCheck.lowerVersion &&
    oldestBirth.upperVersion === anchorCheck.upperVersion
  ) {
    if (rekeyed) entries.splice(oldestBirth.index, 1)
  } else {
    onOldestBirthUnverified?.()
  }
  return rekeyed
}

export async function evaluateSectionTimeline(
  input: EvaluateSectionTimelineInput
): Promise<RawHistorySectionTimelineReply> {
  const pageSize = input.pageSize ?? SECTION_TIMELINE_PAGE_SIZE
  const rows = input.rows.length > pageSize + 1 ? input.rows.slice(0, pageSize + 1) : input.rows
  const isFirstPage = input.beforeVersion == null
  const headVersion =
    input.headVersion !== undefined
      ? input.headVersion
      : isFirstPage
        ? (rows[0]?.version ?? null)
        : null

  const emptyReply = (coverage: SectionTimelineCoverage): RawHistorySectionTimelineReply => ({
    mode: 'section-timeline',
    tocId: input.tocId,
    headVersion,
    entries: [],
    hasMoreOlder: false,
    nextBeforeVersion: null,
    coverage,
    oldestTrackedVersion: null,
    profiles: {},
    ...(isFirstPage
      ? { suggestedCompare: { baseVersion: null, targetVersion: headVersion, reason: 'none' } }
      : {})
  })

  if (rows.length === 0) return emptyReply('complete')

  const form = resolveTimelineFormVersion(input, rows[0])
  if (!form.ok) return emptyReply(form.coverage)

  const walk = walkTimelineRows(rows, form.formVersion, pageSize)
  const sinceMs = input.sinceMs ?? Number.NaN
  const headPrint = isFirstPage ? rows[0].sectionPrint : null
  let anchor: SectionTimelineAnchorRow | null = null
  if (isFirstPage) {
    if (input.resolvedAnchor !== undefined) {
      anchor = input.resolvedAnchor
    } else if (Number.isFinite(sinceMs)) {
      anchor =
        resolveAnchorFromWindow(rows.map(toTimelineAnchorRow), sinceMs, rows.length <= pageSize) ??
        input.fallbackAnchor ??
        null
    }
  }

  const birthCheck = { headVersion, headPrint, formVersion: form.formVersion, anchor }
  const anchorCheck =
    isFirstPage && needsAnchorBirthRekeyCheck(birthCheck)
      ? {
          lowerVersion: birthCheck.anchor.version,
          upperVersion: birthCheck.headVersion,
          upperPrint: birthCheck.headPrint
        }
      : null

  const anchorBirthRekeyed = await applyBirthRekeyCheck({
    entries: walk.entries,
    oldestBirth: walk.oldestBirth,
    anchorCheck,
    isBirthRekeyed: input.isBirthRekeyed,
    onOldestBirthUnverified: input.onOldestBirthUnverified
  })

  const suggestedCompare = isFirstPage
    ? computeSuggestedCompare({
        headVersion,
        headPrint,
        formVersion: form.formVersion,
        entries: walk.entries,
        anchor,
        anchorBirthRekeyed
      })
    : undefined

  return {
    mode: 'section-timeline',
    tocId: input.tocId,
    headVersion,
    entries: walk.entries,
    hasMoreOlder: walk.hasMoreOlder,
    nextBeforeVersion: walk.nextBeforeVersion,
    coverage: walk.coverage,
    oldestTrackedVersion: walk.oldestTrackedVersion,
    profiles: {},
    ...(suggestedCompare ? { suggestedCompare } : {})
  }
}
