import type { Decoration } from '@tiptap/pm/view'
import type { AiAppProvenanceLabel, HistoryItem, VersionTrigger } from '@types'

export const HISTORY_SIDEBAR_VIRTUALIZE_THRESHOLD = 80

export interface VersionSession {
  id: string
  versions: HistoryItem[]
  startTime: Date
  endTime: Date
  isLatest: boolean
}

export type GroupedByDay = Record<string, VersionSession[]>

export type SidebarRow =
  | { kind: 'day-header'; dayKey: string; label: string }
  | { kind: 'single-version'; session: VersionSession; version: HistoryItem }
  | { kind: 'session'; session: VersionSession; expanded: boolean }

export type CompareSinceOrigin = 'notification' | 'url' | 'section'

export interface PendingCompareSince {
  documentId: string
  since: string
  origin: CompareSinceOrigin
}

export interface PendingCompareSection {
  documentId: string
  tocId: string
  since: string | null
  returnToHeadingChat?: boolean
}

export type PendingCompare =
  ({ kind: 'since' } & PendingCompareSince) | ({ kind: 'section' } & PendingCompareSection)

export type SectionCompareStatus =
  'changed' | 'unchanged' | 'subheadings-only' | 'added' | 'not-in-active' | 'duplicate'

export type SectionTimelineChangeKind = 'edited' | 'added' | 'removed' | 'gap'

export type SectionTimelineCoverage =
  'complete' | 'partial-unprinted' | 'format-mismatch' | 'unprinted'

export interface SectionTimelineEntry {
  readonly version: number
  readonly beforeVersion: number | null
  readonly createdAt: string
  readonly commitMessage?: string | null
  readonly trigger?: VersionTrigger | null
  readonly viaApp?: AiAppProvenanceLabel | null
  readonly triggeredBy?: string | null
  readonly contributors?: string[]
  readonly changeKind: SectionTimelineChangeKind
}

export interface SectionSuggestedCompare {
  readonly baseVersion: number | null
  readonly targetVersion: number | null
  readonly reason: 'since-changed' | 'last-section-edit' | 'none'
  readonly lastEditVersion?: number
  readonly lastEditAt?: string
}

export interface HistorySectionScopeState {
  readonly documentId: string | null
  readonly tocId: string | null
  readonly headingText: string | null
  readonly sectionStatus: SectionCompareStatus | null
  readonly hasSubheadings: boolean
  readonly includeSubheadings: boolean
  /** True once user explicitly toggled includeSubheadings so auto-expand doesn't override them. */
  readonly includeSubheadingsUserChoice: boolean
  readonly sidebarFilter: 'section' | 'all'
  readonly timelineStatus: 'idle' | 'loading' | 'ready' | 'degraded'
  readonly timelineEntries: readonly SectionTimelineEntry[]
  readonly timelineHasMore: boolean
  readonly timelineNextBefore: number | null
  readonly timelinePendingBefore: number | null
  readonly timelineHeadVersion: number | null
  readonly coverage: SectionTimelineCoverage | null
  readonly oldestTrackedVersion: number | null
  readonly suggestedCompare: SectionSuggestedCompare | null
  readonly inspectedEditVersion: number | null
  readonly lastEditAt: string | null
  readonly lastEditVersion: number | null
}

export interface SectionRanges {
  headingPos: number
  headingEndPos: number
  headingLevel: number
  headingText: string
  /** Heading + direct body up to the next heading of any level. */
  flat: { from: number; to: number }
  /** Child sub-headings and their content (empty range `{ from: flat.to, to: flat.to }` when none). */
  nested: { from: number; to: number }
  hasSubheadings: boolean
}

export type SectionLookupResult =
  { status: 'found'; ranges: SectionRanges } | { status: 'missing' } | { status: 'duplicate' }

export interface BuildCompareDecorationsOptions {
  /** When set, diff only the section matching this `toc-id`. */
  sectionTocId?: string | null
  /** Include child sub-headings under the focused section in the diff span. */
  includeSubheadings?: boolean
  /** True when the user explicitly chose flat vs subheadings; disables auto-expand. */
  includeSubheadingsUserChoice?: boolean
  maxBlockTokens?: number
  maxLcsCells?: number
}

export interface CompareChangeStep {
  from: number
  to: number
}

export type CompareDecorationsResult =
  | {
      decorations: Decoration[]
      steps: CompareChangeStep[]
      coarse: boolean
      sectionStatus: SectionCompareStatus | null
      sectionHeadingText: string | null
      sectionHeadingPos: number | null
      hasSubheadings: boolean
      autoExpandedSubheadings: boolean
    }
  | { error: 'undecodable' }

export type AuthorRosterRow = {
  /** A userId, or the literal `anonymous` / `unrecorded`. */
  key: string
  kind: 'user' | 'anonymous' | 'unrecorded'
  userId?: string
  count: number
}

export type AuthorRoster = {
  rows: AuthorRosterRow[]
  blockIndicesByKey: Map<string, number[]>
  /** Per block, the keys whose text sits in it. Empty means no binding. */
  blockKeys: string[][]
  /** Blocks holding at least one bound clientID. Per-person counts sum above this. */
  knownCount: number
  totalCount: number
}

export type HistoryAuthorship =
  | { status: 'pending' }
  | { status: 'unaligned' }
  | { status: 'ready'; roster: AuthorRoster; types: string[] }

export type PadTitleChangeNotice = {
  titleFrom: string
  titleTo: string
  userName: string
}

export interface CompareToggleTarget {
  readonly baseVersion: number
  readonly inspectedEditVersion?: number | null
  readonly useSuggestedSince?: boolean
}

export type HistoryCompareAction =
  | { kind: 'toggle' }
  | { kind: 'pick-base'; version: number }
  | { kind: 'show-whole-doc' }
  | { kind: 'step'; delta: 1 | -1 }
  | { kind: 'exit' }

export interface SerializedSectionSlice {
  html: string
  text: string
  headingText: string
}

export type CopySectionResult = 'rich' | 'plain' | 'unavailable' | 'failed'

export type HistoryToolbarVersion = HistoryItem & { isLatestVersion: boolean }

export type HistorySidebarRowHandlers = {
  activeVersion: number
  latestVersion: number
  openDays: ReadonlySet<string>
  onToggleDay: (dayKey: string) => void
  onToggleSession: (sessionId: string) => void
  onSelectVersion: (version: number) => void
  /** Mobile compare picker: hide copy-link and block picking the viewed version. */
  comparePick?: boolean
  /** Desktop compare mode: block picking the viewed version (B) while keeping copy-link. */
  disableActivePick?: boolean
  /** True while rendering the `This section` Edit Log (hides A/B badges, shows exception sublabels). */
  sectionEditLog?: boolean
  /** In `This section` Edit Log: versions highlighted as inspected or inside an active `Last left` range. */
  highlightedVersions?: ReadonlySet<number>
  /** In `This section` Edit Log: map of version -> changeKind for exception sublabels (`added` / `removed`). */
  changeKindByVersion?: ReadonlyMap<number, SectionTimelineChangeKind>
  /** In `All versions`: versions present in `sectionScope.timelineEntries` (quiet `bg-info` dot on non-active rows). */
  sectionEditedVersions?: ReadonlySet<number>
}

export type HistoryVersionRowOptions = Omit<
  HistorySidebarRowHandlers,
  'openDays' | 'onToggleDay' | 'onToggleSession'
>
