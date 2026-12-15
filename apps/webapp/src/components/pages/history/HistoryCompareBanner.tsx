import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { type HistorySessionState, useHistoryStore } from '@stores'
import type { HistoryItem } from '@types'
import { useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { formatCompareDay, formatTime, isSameCalendarDay } from './helpers'
import { historySession } from './historySession'
import type { SectionTimelineEntry } from './types'

const COARSE_DIFF_NOTE = 'Very large difference — some parts are shown as combined blocks.'

const showWholeDocument = () => historySession.compare({ kind: 'show-whole-doc' })

const toggleSubheadings = () => historySession.toggleSectionSubheadings()

const selectBannerState = (s: HistorySessionState) => ({
  compareMode: s.compare.active,
  loadingHistory: s.loading,
  pendingCompareVersion: s.compare.pendingBaseVersion,
  compareBaseItem: s.compare.baseItem,
  activeHistory: s.active,
  historyList: s.list,
  compareSince: s.compare.since,
  compareCoarse: s.compare.coarse,
  sectionTocId: s.sectionScope.tocId,
  sectionStatus: s.sectionScope.sectionStatus,
  sectionHeadingText: s.sectionScope.headingText,
  hasSubheadings: s.sectionScope.hasSubheadings,
  includeSubheadings: s.sectionScope.includeSubheadings,
  lastEditAt: s.sectionScope.lastEditAt,
  lastEditVersion: s.sectionScope.lastEditVersion,
  inspectedEditVersion: s.sectionScope.inspectedEditVersion,
  timelineStatus: s.sectionScope.timelineStatus,
  timelineEntries: s.sectionScope.timelineEntries,
  hasPendingSectionCompare: s.pendingCompare?.kind === 'section'
})

type BannerState = ReturnType<typeof selectBannerState>

type HistoryBannerModel =
  | {
      kind: 'section'
      headingText: string | null
      statusLabel: string
      detail: string | null
      showSubheadingsToggle: boolean
      jumpLastVersionTarget: number | null
    }
  | { kind: 'whole-doc'; title: string; detail: string | null }

function formatBannerInstant(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const time = formatTime(date)
  return isSameCalendarDay(date, new Date()) ? time : `${formatCompareDay(date)}, ${time}`
}

function formatStampedLabel(
  prefix: string,
  iso: string | null | undefined,
  fallback: string
): string {
  const stamp = formatBannerInstant(iso)
  return stamp ? `${prefix} ${stamp}` : fallback
}

function countWindowContributors(
  historyList: readonly HistoryItem[],
  baseVersion: number,
  activeVersion: number
): number {
  const lo = Math.min(baseVersion, activeVersion)
  const hi = Math.max(baseVersion, activeVersion)
  const ids = new Set<string>()
  for (const item of historyList) {
    if (item.version <= lo || item.version > hi) continue
    const contributors = item.contributors ?? []
    if (contributors.length > 0) {
      for (const id of contributors) ids.add(id)
    } else if (item.triggeredBy) {
      ids.add(item.triggeredBy)
    }
  }
  return ids.size
}

function resolveJumpLastVersionTarget(
  activeEntry: SectionTimelineEntry | null,
  newestEntry: SectionTimelineEntry | null,
  timelineEntries: readonly SectionTimelineEntry[],
  lastEditVersion: number | null
): number | null {
  if (activeEntry?.changeKind === 'removed') return activeEntry.beforeVersion ?? null
  if (newestEntry?.changeKind === 'removed') {
    return (
      newestEntry.beforeVersion ??
      timelineEntries.find((entry) => entry.changeKind !== 'removed')?.version ??
      null
    )
  }
  return newestEntry?.version ?? lastEditVersion
}

function resolveSectionStatusLabel(
  s: BannerState,
  mode: 'missing' | 'compare' | 'idle',
  activeEntry: SectionTimelineEntry | null,
  newestEntry: SectionTimelineEntry | null
): string | null {
  if (mode === 'missing') {
    if (s.sectionStatus === 'duplicate') return 'Duplicate section ID'
    if (activeEntry?.changeKind === 'removed') {
      return formatStampedLabel('Removed', activeEntry.createdAt, 'Removed')
    }
    const headVersion = s.historyList[0]?.version ?? null
    if (headVersion == null || s.activeHistory?.version !== headVersion) {
      return 'Not in this version'
    }
    if (newestEntry?.changeKind === 'removed') {
      return formatStampedLabel('Removed', newestEntry.createdAt, 'Removed')
    }
    if (s.lastEditVersion != null) {
      return formatStampedLabel('Removed', s.lastEditAt, 'Removed')
    }
    return 'Not saved to history yet'
  }

  if (mode === 'idle') {
    const settling =
      s.loadingHistory ||
      (s.compareMode && s.pendingCompareVersion != null) ||
      s.timelineStatus === 'loading' ||
      s.hasPendingSectionCompare
    if (settling) return 'Section history'
    if (s.historyList.length === 0) return 'No saved versions yet'
    if (s.historyList.length === 1) return 'Only 1 saved version'
    return formatStampedLabel('Viewing', s.activeHistory?.createdAt, 'Section history')
  }

  const inspectedEntry =
    s.inspectedEditVersion != null
      ? (s.timelineEntries.find((entry) => entry.version === s.inspectedEditVersion) ?? null)
      : null

  switch (s.sectionStatus) {
    case 'changed': {
      if (s.compareSince) return 'Changed since you left'
      if (s.inspectedEditVersion == null) return 'Changed in this range'
      const isOlder = newestEntry != null && s.inspectedEditVersion !== newestEntry.version
      const editIso = inspectedEntry?.createdAt ?? s.lastEditAt ?? s.activeHistory?.createdAt
      return formatStampedLabel(
        isOlder ? 'Edited' : 'Last edited',
        editIso,
        'Changed in this range'
      )
    }
    case 'added': {
      const addedEntry =
        (inspectedEntry?.changeKind === 'added' ? inspectedEntry : null) ??
        s.timelineEntries.find((entry) => entry.changeKind === 'added')
      return addedEntry
        ? formatStampedLabel('Added', addedEntry.createdAt, 'Added')
        : formatStampedLabel('Added after', s.compareBaseItem?.createdAt, 'Added in this range')
    }
    case 'subheadings-only':
      return 'Only sub-headings changed'
    case 'unchanged':
      return formatStampedLabel(
        'Unchanged since',
        s.compareSince || s.compareBaseItem?.createdAt,
        'No changes in this range'
      )
    case 'not-in-active':
    case 'duplicate':
    case null:
      return null
    default: {
      const _exhaustive: never = s.sectionStatus
      return _exhaustive
    }
  }
}

function resolveHistoryBannerModel(
  s: BannerState,
  isCompareReady: boolean
): HistoryBannerModel | null {
  if (!s.compareMode && s.sectionTocId == null) return null
  const coarseNote = s.compareCoarse ? COARSE_DIFF_NOTE : null

  if (s.sectionTocId != null) {
    const activeVersion = s.activeHistory?.version ?? null
    const activeEntry =
      activeVersion != null
        ? (s.timelineEntries.find((entry) => entry.version === activeVersion) ?? null)
        : null
    const newestEntry = s.timelineEntries[0] ?? null
    const isMissing =
      !s.loadingHistory && (s.sectionStatus === 'not-in-active' || s.sectionStatus === 'duplicate')
    const mode = isMissing
      ? 'missing'
      : isCompareReady && s.sectionStatus != null
        ? 'compare'
        : 'idle'

    const statusLabel = resolveSectionStatusLabel(s, mode, activeEntry, newestEntry)
    if (!statusLabel) return null

    const rawJumpTarget = isMissing
      ? resolveJumpLastVersionTarget(activeEntry, newestEntry, s.timelineEntries, s.lastEditVersion)
      : null

    return {
      kind: 'section',
      headingText: s.sectionHeadingText,
      statusLabel,
      detail: mode === 'compare' ? coarseNote : null,
      showSubheadingsToggle: !isMissing && s.hasSubheadings && !s.loadingHistory,
      jumpLastVersionTarget:
        rawJumpTarget != null && activeVersion !== rawJumpTarget ? rawJumpTarget : null
    }
  }

  if (!isCompareReady || !s.compareBaseItem) return null
  if (s.compareSince) {
    const contributors = s.activeHistory
      ? countWindowContributors(s.historyList, s.compareBaseItem.version, s.activeHistory.version)
      : 0
    const sinceStamp = formatBannerInstant(s.compareSince)
    const suffix =
      contributors > 0
        ? ` · ${contributors} ${contributors === 1 ? 'contributor' : 'contributors'}`
        : ''
    return {
      kind: 'whole-doc',
      title: `Changes since you left${sinceStamp ? ` (${sinceStamp})` : ''}${suffix}`,
      detail: coarseNote
    }
  }
  return coarseNote ? { kind: 'whole-doc', title: coarseNote, detail: null } : null
}

function SectionBannerTitle({
  headingText,
  statusLabel
}: {
  headingText: string | null
  statusLabel: string
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
      {headingText ? (
        <>
          <span className="max-w-[22ch] truncate font-medium sm:max-w-[34ch]" title={headingText}>
            {headingText}
          </span>
          <span aria-hidden className="text-base-content/40 shrink-0 font-normal">
            ·
          </span>
        </>
      ) : null}
      <span className="font-semibold">{statusLabel}</span>
    </span>
  )
}

function HistoryCompareBannerInner() {
  const state = useHistoryStore(useShallow(selectBannerState))
  const containerRef = useRef<HTMLDivElement>(null)
  const focusedSectionKeyRef = useRef<string | null>(null)

  const isSectionMode = state.sectionTocId != null
  const activeVersion = state.activeHistory?.version ?? null
  const isCompareReady =
    state.compareMode &&
    !state.loadingHistory &&
    state.pendingCompareVersion == null &&
    state.compareBaseItem != null
  const isSectionBannerReady =
    isSectionMode &&
    !state.loadingHistory &&
    activeVersion != null &&
    (!state.compareMode || isCompareReady)

  useEffect(() => {
    if (!isSectionBannerReady) {
      if (!isSectionMode) focusedSectionKeyRef.current = null
      return
    }
    const key = `${activeVersion}:${state.sectionTocId}`
    if (focusedSectionKeyRef.current === key) return
    focusedSectionKeyRef.current = key

    if (document.activeElement === document.body) {
      containerRef.current?.focus({ preventScroll: true })
    }
  }, [isSectionBannerReady, isSectionMode, activeVersion, state.sectionTocId])

  const model = resolveHistoryBannerModel(state, isCompareReady)
  if (!model) return null

  const isSection = model.kind === 'section'
  const jumpTarget = isSection ? model.jumpLastVersionTarget : null
  const title = isSection ? (
    <SectionBannerTitle headingText={model.headingText} statusLabel={model.statusLabel} />
  ) : (
    model.title
  )
  const actions = isSection ? (
    <>
      {jumpTarget != null ? (
        <Button variant="quiet" onClick={() => historySession.watch(jumpTarget)}>
          View last version
        </Button>
      ) : null}
      {model.showSubheadingsToggle ? (
        <Button variant="quiet" onClick={toggleSubheadings}>
          {state.includeSubheadings ? 'This heading only' : 'Include sub-headings'}
        </Button>
      ) : null}
      <Button variant="quiet" onClick={showWholeDocument}>
        Show whole document
      </Button>
    </>
  ) : undefined

  return (
    <div
      ref={isSection ? containerRef : undefined}
      role={isSection ? 'region' : undefined}
      aria-label={isSection ? 'Section history status' : undefined}
      tabIndex={isSection ? -1 : undefined}
      className="history-compare-banner border-base-300 bg-base-100 shrink-0 border-b px-3 py-2 focus:outline-none print:hidden">
      <Banner
        tone="info"
        title={title}
        actions={actions}
        className="mx-auto w-full max-w-[var(--pad-sheet-max-width)]">
        {model.detail ? <p className="text-base-content/70 text-xs">{model.detail}</p> : null}
      </Banner>
    </div>
  )
}

/** Shared History context banner (whole-doc compare, coarse-diff cap, and section status) so two info banners never stack. */
export function HistoryCompareBanner() {
  const visible = useHistoryStore((s) => s.compare.active || s.sectionScope.tocId != null)
  if (!visible) return null
  return <HistoryCompareBannerInner />
}
