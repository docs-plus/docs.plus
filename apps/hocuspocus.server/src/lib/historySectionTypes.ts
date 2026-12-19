import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'
import { isUsableTocId } from '@docs.plus/doc-diff'

import type { VersionTrigger } from '../types/versionTrigger'
import type { ProfileLite } from './profiles'

/** ~100 s: 60 s maxDebounce + 10 s debounce + ~30 s retries. */
export const LIVE_VISIT_COMMIT_DELAY_MS = 100_000

export const SECTION_SCAN_PAGE_SIZE = 25
export const SECTION_SCAN_MAX_ROWS = 200

/** SQL fetches `SECTION_TIMELINE_PAGE_SIZE + 1` (101) rows so row #101 is the lower comparator. */
export const SECTION_TIMELINE_PAGE_SIZE = 100

type HistorySectionChangedTocRequest = {
  mode: 'changed-toc'
  documentId: string
  since?: string
}

type HistorySectionHeadingStatusRequest = {
  mode: 'heading-status'
  documentId: string
  tocId?: string
  since?: string
}

type HistorySectionTimelineRequest = {
  mode: 'section-timeline'
  documentId: string
  tocId?: string
  since?: string
  beforeVersion?: number
}

export type HistorySectionRequest =
  | HistorySectionChangedTocRequest
  | HistorySectionHeadingStatusRequest
  | HistorySectionTimelineRequest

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

export type SectionTimelineChangeKind = 'edited' | 'added' | 'removed' | 'gap'

export type SectionTimelineCoverage =
  'complete' | 'partial-unprinted' | 'format-mismatch' | 'unprinted'

export type SectionTimelineEntry = {
  readonly version: number
  readonly beforeVersion: number | null
  readonly createdAt: string
  readonly commitMessage: string | null
  readonly trigger: VersionTrigger | null
  readonly triggeredBy: string | null
  readonly viaApp: AiAppProvenanceLabel | null
  readonly contributors: readonly string[]
  readonly changeKind: SectionTimelineChangeKind
}

/** Unmasked DB-shaped timeline entry stored in `sectionTimelineCache`; projected per viewer on read. */
export type RawSectionTimelineEntry = Omit<SectionTimelineEntry, 'viaApp'> & {
  readonly viaApp: string | null
}

export type SectionSuggestedCompare = {
  readonly baseVersion: number | null
  readonly targetVersion: number | null
  readonly reason: 'since-changed' | 'last-section-edit' | 'none'
  readonly lastEditVersion?: number
  readonly lastEditAt?: string
}

export type HistorySectionTimelineReply = {
  readonly mode: 'section-timeline'
  readonly tocId: string
  readonly headVersion: number | null
  readonly entries: readonly SectionTimelineEntry[]
  readonly hasMoreOlder: boolean
  readonly nextBeforeVersion: number | null
  readonly coverage: SectionTimelineCoverage
  readonly oldestTrackedVersion: number | null
  readonly profiles: Readonly<Record<string, ProfileLite>>
  readonly suggestedCompare?: SectionSuggestedCompare
  readonly degraded?: true
}

export type RawHistorySectionTimelineReply = Omit<HistorySectionTimelineReply, 'entries'> & {
  readonly entries: readonly RawSectionTimelineEntry[]
}

export type HistorySectionReply =
  HistorySectionChangedTocReply | HistorySectionHeadingStatusReply | HistorySectionTimelineReply

export interface HistorySectionContext {
  connection: object
  userId: string | null
  arrivedAt: number | null
  /** Gate for chat-only `changed-toc` & `heading-status` (`DOC_SECTION_CHANGE_LINE`). */
  enabled: boolean
  /** Independent gate for `section-timeline` (defaults to true; decoupled from `enabled`). */
  timelineEnabled?: boolean
}

export interface SectionScanRow {
  version: number
  createdAt: Date
  trigger: string | null
  triggeredBy: string | null
  contributors: string[]
  /** True when `"sectionPrints" IS NOT NULL` on the row. */
  hasPrints: boolean
  /** Null when this version row has no `sectionPrints` stored (e.g., fallback or pre-deploy). */
  printVersion: string | null
  /** This `tocId`'s print string on a printed row, or null when absent/empty on that row. */
  sectionPrint: string | null
}

export interface SectionTimelineScanRow {
  version: number
  createdAt: Date
  commitMessage: string | null
  trigger: VersionTrigger | null
  triggeredBy: string | null
  viaApp?: string | null
  contributors: string[]
  hasPrints: boolean
  printVersion: string | null
  sectionPrint: string | null
}

export interface SectionTimelineAnchorRow {
  readonly version: number
  readonly createdAtMs: number
  readonly hasPrints: boolean
  readonly printVersion: string | null
  readonly sectionPrint: string | null
}

export interface CheckedBirthVerdict {
  readonly lowerVersion: number
  readonly upperVersion: number
  readonly rekeyed: boolean
}

export type BirthRekeyCheck = (params: {
  lowerVersion: number
  upperVersion: number
  upperPrint: string
}) => Promise<boolean>

export interface EvaluateSectionTimelineInput {
  tocId: string
  rows: readonly SectionTimelineScanRow[]
  beforeVersion?: number
  headVersion?: number | null
  /** Page 2+: whether head has `sectionPrints IS NOT NULL` (distinguishes unprinted vs format-mismatch). */
  headHasPrints?: boolean
  expectedPrintVersion?: string | null
  sinceMs?: number
  fallbackAnchor?: SectionTimelineAnchorRow | null
  /** Pre-resolved `Anchor(since)` so page-1 cache misses skip re-scanning `rows`. */
  resolvedAnchor?: SectionTimelineAnchorRow | null
  isBirthRekeyed?: BirthRekeyCheck
  /**
   * Called when `oldestBirth` could not be verified independently because the 1-check budget
   * was spent on a distinct `anchor -> head` check; callers must skip caching `baseReply`.
   */
  onOldestBirthUnverified?: () => void
  pageSize?: number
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

export const degradedTimelineReply = (
  tocId: string,
  headVersion: number | null = null
): HistorySectionTimelineReply => ({
  mode: 'section-timeline',
  tocId,
  headVersion,
  entries: [],
  hasMoreOlder: false,
  nextBeforeVersion: null,
  coverage: 'unprinted',
  oldestTrackedVersion: null,
  profiles: {},
  degraded: true
})

export function sectionFallbackReply(
  mode: HistorySectionRequest['mode'],
  rawTocId?: string
): HistorySectionReply {
  if (mode === 'changed-toc') return degradedTocReply()
  const tocId = isUsableTocId(rawTocId) ? rawTocId : ''
  return mode === 'heading-status' ? unknownHeadingReply(tocId) : degradedTimelineReply(tocId)
}
