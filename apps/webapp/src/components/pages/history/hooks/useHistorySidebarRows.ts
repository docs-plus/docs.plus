import { useHistoryStore } from '@stores'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { groupSessionsByDay, timelineEntryToHistoryItem } from '../helpers'
import type { SectionTimelineChangeKind } from '../types'
import { buildHistorySidebarRows } from '../utils/sidebarRows'
import { useHistorySidebarCollapse } from './useHistorySidebarCollapse'

const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set()
const EMPTY_CHANGE_KIND_MAP: ReadonlyMap<number, SectionTimelineChangeKind> = new Map()

export function useHistorySidebarRows(options?: { forceAllVersions?: boolean }) {
  const forceAllVersions = Boolean(options?.forceAllVersions)
  const {
    activeHistory,
    historyList,
    compareActive,
    compareBaseVersion,
    sectionTocId,
    sidebarFilter,
    timelineEntries,
    inspectedEditVersion
  } = useHistoryStore(
    useShallow((state) => ({
      activeHistory: state.active,
      historyList: state.list,
      compareActive: state.compare.active,
      compareBaseVersion: state.compare.active
        ? (state.compare.baseItem?.version ?? state.compare.pendingBaseVersion)
        : null,
      sectionTocId: state.sectionScope.tocId,
      sidebarFilter: state.sectionScope.sidebarFilter,
      timelineEntries: state.sectionScope.timelineEntries,
      inspectedEditVersion: state.sectionScope.inspectedEditVersion
    }))
  )

  const headVersion = historyList[0]?.version ?? null
  const activeVersion = (activeHistory ?? historyList[0])?.version ?? 0
  const isSectionEditLog = !forceAllVersions && sectionTocId != null && sidebarFilter === 'section'

  const sectionItems = useMemo(
    () => (isSectionEditLog ? timelineEntries.map(timelineEntryToHistoryItem) : null),
    [isSectionEditLog, timelineEntries]
  )

  const groupedByDay = useMemo(() => {
    const items = sectionItems ?? historyList
    return items.length > 0 ? groupSessionsByDay(items, headVersion) : {}
  }, [sectionItems, historyList, headVersion])

  const changeKindByVersion = useMemo(() => {
    if (!isSectionEditLog || timelineEntries.length === 0) return EMPTY_CHANGE_KIND_MAP
    const map = new Map<number, SectionTimelineChangeKind>()
    for (const entry of timelineEntries) {
      map.set(entry.version, entry.changeKind)
    }
    return map
  }, [isSectionEditLog, timelineEntries])

  const sectionEditedVersions = useMemo(() => {
    if (isSectionEditLog || sectionTocId == null || timelineEntries.length === 0) {
      return EMPTY_NUMBER_SET
    }
    return new Set(timelineEntries.map((entry) => entry.version))
  }, [isSectionEditLog, sectionTocId, timelineEntries])

  const highlightedVersions = useMemo(() => {
    if (!isSectionEditLog || timelineEntries.length === 0) return EMPTY_NUMBER_SET
    if (inspectedEditVersion != null) return new Set([inspectedEditVersion])

    if (compareActive) {
      if (compareBaseVersion == null || activeVersion <= 0) return EMPTY_NUMBER_SET
      const lo = Math.min(compareBaseVersion, activeVersion)
      const hi = Math.max(compareBaseVersion, activeVersion)
      const set = new Set<number>()
      for (const entry of timelineEntries) {
        if (entry.version > lo && entry.version <= hi) set.add(entry.version)
      }
      return set.size > 0 ? set : EMPTY_NUMBER_SET
    }

    if (activeVersion > 0 && changeKindByVersion.has(activeVersion)) {
      return new Set([activeVersion])
    }
    return EMPTY_NUMBER_SET
  }, [
    isSectionEditLog,
    timelineEntries,
    inspectedEditVersion,
    compareActive,
    compareBaseVersion,
    activeVersion,
    changeKindByVersion
  ])

  const { openDays, expandedSessions, toggleDay, toggleSession } = useHistorySidebarCollapse(
    groupedByDay,
    activeVersion,
    compareBaseVersion,
    isSectionEditLog ? { targetVersions: highlightedVersions, fallbackToFirstDay: true } : undefined
  )
  const rows = useMemo(
    () => buildHistorySidebarRows(groupedByDay, openDays, expandedSessions),
    [groupedByDay, openDays, expandedSessions]
  )

  return {
    historyList,
    activeVersion,
    compareActive,
    sectionTocId,
    sidebarFilter,
    timelineEntries,
    isSectionEditLog,
    rows,
    openDays,
    toggleDay,
    toggleSession,
    highlightedVersions,
    changeKindByVersion,
    sectionEditedVersions
  }
}
