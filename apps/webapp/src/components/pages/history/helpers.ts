import type { HistorySessionState } from '@stores'
import type { HistoryItem, ProviderStatus } from '@types'
import { shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'

import type {
  CompareToggleTarget,
  GroupedByDay,
  HistorySectionScopeState,
  SectionTimelineEntry,
  VersionSession
} from './types'
import { findUniqueSectionRanges } from './utils/sectionRanges'

const SESSION_GAP_MS = 2 * 60 * 1000

export const formatTime = (date: Date | string): string => {
  return new Date(date).toLocaleTimeString(navigator.language, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  })
}

const formatDateHeader = (date: Date | string): string => {
  const d = new Date(date)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(today.getTime() - 86400000)
  const dateOnly = new Date(d.getFullYear(), d.getMonth(), d.getDate())

  if (dateOnly.getTime() === today.getTime()) return 'Today'
  if (dateOnly.getTime() === yesterday.getTime()) return 'Yesterday'

  return d.toLocaleDateString(navigator.language, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  })
}

const groupVersionsIntoSessions = (
  versions: readonly HistoryItem[],
  latestVersion?: number | null
): VersionSession[] => {
  if (versions.length === 0) return []

  const sorted = [...versions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )
  const effectiveLatest = latestVersion === undefined ? sorted[0].version : latestVersion

  const sessions: VersionSession[] = []
  let currentSession: HistoryItem[] = [sorted[0]]

  for (let i = 1; i < sorted.length; i++) {
    const current = new Date(sorted[i].createdAt).getTime()
    const prev = new Date(sorted[i - 1].createdAt).getTime()

    if (prev - current <= SESSION_GAP_MS) {
      currentSession.push(sorted[i])
    } else {
      sessions.push(
        createSession(
          currentSession,
          effectiveLatest != null && currentSession.some((v) => v.version === effectiveLatest)
        )
      )
      currentSession = [sorted[i]]
    }
  }

  if (currentSession.length > 0) {
    sessions.push(
      createSession(
        currentSession,
        effectiveLatest != null && currentSession.some((v) => v.version === effectiveLatest)
      )
    )
  }

  return sessions
}

const createSession = (versions: HistoryItem[], isLatest: boolean): VersionSession => {
  const times = versions.map((v) => new Date(v.createdAt).getTime())
  return {
    id: `session-${versions[0].version}`,
    versions,
    startTime: new Date(Math.min(...times)),
    endTime: new Date(Math.max(...times)),
    isLatest
  }
}

export const groupSessionsByDay = (
  history: readonly HistoryItem[],
  latestVersion?: number | null
): GroupedByDay => {
  const sessions = groupVersionsIntoSessions(history, latestVersion)

  return sessions.reduce((groups, session) => {
    const dayKey = formatDateHeader(session.endTime)

    if (!groups[dayKey]) {
      groups[dayKey] = []
    }
    groups[dayKey].push(session)
    return groups
  }, {} as GroupedByDay)
}

export const sessionContainsVersion = (session: VersionSession, version: number): boolean => {
  return session.versions.some((v) => v.version === version)
}

export const formatVersionDate = (date: Date | string) => {
  const dateObj = new Date(date)
  return {
    date: dateObj.toLocaleDateString(navigator.language, {
      month: 'long',
      day: 'numeric'
    }),
    time: dateObj.toLocaleTimeString(navigator.language, {
      hour: 'numeric',
      minute: '2-digit'
    })
  }
}

export const isSameCalendarDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

export function formatCompareDay(date: Date): string {
  const now = new Date()
  return date.toLocaleDateString(navigator.language, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  })
}

/** Visible pair for the compare strip. Same day keeps times only. Cross-day adds a short date. */
export function formatCompareRange(from: Date | string, to: Date | string) {
  const a = new Date(from)
  const b = new Date(to)
  const includeDate = !isSameCalendarDay(a, b)
  const fromTime = formatTime(a)
  const toTime = formatTime(b)
  const fromStamp = formatVersionDate(a)
  const toStamp = formatVersionDate(b)
  return {
    fromLabel: includeDate ? `${formatCompareDay(a)}, ${fromTime}` : fromTime,
    toLabel: includeDate ? `${formatCompareDay(b)}, ${toTime}` : toTime,
    ariaLabel: `Comparing ${fromStamp.date} at ${fromStamp.time} to ${toStamp.date} at ${toStamp.time}`
  }
}

/**
 * Versions saved after `version`. Null means the active version is not in the list, a
 * real state after row eviction. The caller must not report that null as "none".
 */
export const countVersionsAfter = (
  list: readonly HistoryItem[],
  version: number | undefined
): number | null => {
  if (version == null) return null
  const index = list.findIndex((item) => item.version === version)
  return index < 0 ? null : index
}

export function timelineEntryToHistoryItem(entry: SectionTimelineEntry): HistoryItem {
  return {
    version: entry.version,
    createdAt: entry.createdAt,
    ...(entry.commitMessage ? { commitMessage: entry.commitMessage } : {}),
    ...(entry.trigger !== undefined ? { trigger: entry.trigger } : {}),
    ...(entry.viaApp !== undefined ? { viaApp: entry.viaApp } : {}),
    ...(entry.triggeredBy !== undefined ? { triggeredBy: entry.triggeredBy } : {}),
    ...(entry.contributors ? { contributors: entry.contributors } : {})
  }
}

/**
 * Resolves metadata for `active` across `list` (50-row page), `sectionScope.timelineEntries`
 * (100-row scan), and `active` itself so off-page section edits (rows 51-100) never drop metadata.
 */
export function resolveVersionMetadata(
  active: HistoryItem | null,
  list: readonly HistoryItem[],
  timelineEntries: readonly SectionTimelineEntry[]
): HistoryItem | null {
  if (!active) return null
  const listMatch = list.find((item) => item.version === active.version)
  if (listMatch) return listMatch
  const timelineMatch = timelineEntries.find((entry) => entry.version === active.version)
  if (timelineMatch) {
    return {
      ...active,
      ...timelineEntryToHistoryItem(timelineMatch)
    }
  }
  return active
}

export function isHistorySyncError(params: {
  providerSyncing: boolean
  providerStatus: ProviderStatus
  loadingHistory: boolean
}): boolean {
  return (
    (params.providerSyncing && shouldShowSyncErrorWhileLoading(params.providerStatus)) ||
    (params.loadingHistory && params.providerStatus === 'offline')
  )
}

export const HISTORY_CHANGES_TOOLTIP =
  'Show what changed between versions (additions, deletions, and formatting edits).'

export function formatRestoreActionCopy(createdAt: Date | string, isSectionScoped: boolean) {
  const { date, time } = formatVersionDate(createdAt)
  const buttonText = isSectionScoped ? 'Restore entire document' : 'Restore this version'
  // The date and time is what the sidebar shows; a version number appears nowhere a reader can see.
  return {
    date,
    time,
    buttonText,
    label: `${buttonText} from ${date} at ${time}`
  }
}

export function formatSectionCoverageFallbackNote(
  oldestTrackedVersion: number | null,
  list: readonly HistoryItem[],
  timelineEntries: readonly SectionTimelineEntry[]
): string {
  const oldestItem =
    oldestTrackedVersion != null
      ? (list.find((item) => item.version === oldestTrackedVersion) ??
        timelineEntries.find((entry) => entry.version === oldestTrackedVersion))
      : undefined
  const date = oldestItem?.createdAt ? new Date(oldestItem.createdAt) : null
  if (date && Number.isFinite(date.getTime())) {
    return `Versions before ${formatCompareDay(date)} aren't tracked by section, so earlier edits aren't listed here.`
  }
  return "Earlier versions aren't tracked by section, so earlier edits aren't listed here."
}

export function canCopyActiveSectionFromState(
  historyState: Pick<
    HistorySessionState,
    'loading' | 'pendingWatchVersion' | 'editor' | 'active' | 'appliedVersion'
  > & { sectionScope: { tocId: string | null } },
  workspace: { providerStatus: ProviderStatus; editor: { providerSyncing: boolean } }
): boolean {
  const showSyncError = isHistorySyncError({
    providerSyncing: workspace.editor.providerSyncing,
    providerStatus: workspace.providerStatus,
    loadingHistory: historyState.loading
  })
  const sectionTocId = historyState.sectionScope.tocId
  if (
    historyState.loading ||
    showSyncError ||
    historyState.pendingWatchVersion != null ||
    !historyState.editor ||
    historyState.editor.isDestroyed ||
    historyState.active == null ||
    historyState.appliedVersion !== historyState.active.version ||
    !sectionTocId
  ) {
    return false
  }
  return findUniqueSectionRanges(historyState.editor.state.doc, sectionTocId) !== null
}

function previousVersionTarget(
  list: readonly HistoryItem[],
  activeVersion: number
): CompareToggleTarget | null {
  const activeIndex = list.findIndex((item) => item.version === activeVersion)
  const previousEntry = activeIndex >= 0 ? list[activeIndex + 1] : undefined
  return previousEntry ? { baseVersion: previousEntry.version } : null
}

/**
 * Resolves the Compare base version when toggling Compare ON from the desktop toolbar.
 * Guards `idle`/`loading` timeline states and only falls back to a whole-doc neighbor when
 * viewing `All versions`, a parent with sub-headings, a pre-tracking version, or unprinted/degraded mode.
 */
export function resolveCompareToggleTarget(params: {
  activeVersion: number | null | undefined
  list: readonly HistoryItem[]
  sectionScope: Pick<
    HistorySectionScopeState,
    | 'tocId'
    | 'sidebarFilter'
    | 'hasSubheadings'
    | 'timelineStatus'
    | 'coverage'
    | 'oldestTrackedVersion'
    | 'timelineEntries'
    | 'suggestedCompare'
  >
}): CompareToggleTarget | null {
  const { activeVersion, list, sectionScope } = params
  if (activeVersion == null) return null
  if (sectionScope.tocId == null) return previousVersionTarget(list, activeVersion)

  if (sectionScope.timelineStatus === 'idle' || sectionScope.timelineStatus === 'loading') {
    return null
  }
  if (sectionScope.timelineStatus !== 'ready' || sectionScope.coverage === 'unprinted') {
    return previousVersionTarget(list, activeVersion)
  }

  const headVersion = list[0]?.version ?? null
  const matchingEntry = sectionScope.timelineEntries.find(
    (entry) => entry.version === activeVersion
  )

  if (matchingEntry) {
    if (matchingEntry.beforeVersion != null && matchingEntry.beforeVersion !== activeVersion) {
      return {
        baseVersion: matchingEntry.beforeVersion,
        inspectedEditVersion: matchingEntry.version
      }
    }
  } else if (headVersion != null && activeVersion === headVersion) {
    const suggested = sectionScope.suggestedCompare
    if (suggested?.baseVersion != null && suggested.baseVersion !== activeVersion) {
      return {
        baseVersion: suggested.baseVersion,
        inspectedEditVersion:
          suggested.reason === 'last-section-edit' ? (suggested.lastEditVersion ?? null) : null,
        useSuggestedSince: suggested.reason === 'since-changed'
      }
    }
    for (const entry of sectionScope.timelineEntries) {
      if (entry.beforeVersion != null && entry.beforeVersion !== activeVersion) {
        return { baseVersion: entry.beforeVersion, inspectedEditVersion: entry.version }
      }
    }
  }

  const isPreTrackingVersion =
    (sectionScope.coverage === 'partial-unprinted' ||
      sectionScope.coverage === 'format-mismatch') &&
    sectionScope.oldestTrackedVersion != null &&
    activeVersion < sectionScope.oldestTrackedVersion
  const allowNeighborFallback =
    sectionScope.sidebarFilter === 'all' || sectionScope.hasSubheadings || isPreTrackingVersion
  return allowNeighborFallback ? previousVersionTarget(list, activeVersion) : null
}
