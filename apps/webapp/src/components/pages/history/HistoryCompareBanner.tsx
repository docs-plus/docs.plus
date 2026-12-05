import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { useHistoryStore } from '@stores'
import type { HistoryItem } from '@types'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { formatCompareDay, formatTime, isSameCalendarDay } from './helpers'
import { historySession } from './historySession'

function formatBannerInstant(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const time = formatTime(date)
  return isSameCalendarDay(date, new Date()) ? time : `${formatCompareDay(date)}, ${time}`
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

/**
 * Single shared Compare context banner (outside the editor scroll area).
 * Serves whole-document "Changes since you left", coarse-diff cap notices, and
 * `History at a Section` so History never stacks two info banners.
 */
export function HistoryCompareBanner() {
  const {
    compareMode,
    loadingHistory,
    pendingCompareVersion,
    compareBaseItem,
    activeHistory,
    historyList,
    compareSince,
    compareSectionTocId,
    compareSectionStatus,
    compareSectionHeadingText,
    compareCoarse
  } = useHistoryStore(
    useShallow((s) => ({
      compareMode: s.compare.active,
      loadingHistory: s.loading,
      pendingCompareVersion: s.compare.pendingBaseVersion,
      compareBaseItem: s.compare.baseItem,
      activeHistory: s.active,
      historyList: s.list,
      compareSince: s.compare.since,
      compareSectionTocId: s.compare.sectionTocId,
      compareSectionStatus: s.compare.sectionStatus,
      compareSectionHeadingText: s.compare.sectionHeadingText,
      compareCoarse: s.compare.coarse
    }))
  )

  const containerRef = useRef<HTMLDivElement>(null)
  const focusedSectionKeyRef = useRef<string | null>(null)

  const showWholeDocument = useCallback(() => {
    historySession.compare({ kind: 'show-whole-doc' })
  }, [])

  const contributorCount = useMemo(() => {
    if (!compareBaseItem || !activeHistory) return 0
    return countWindowContributors(historyList, compareBaseItem.version, activeHistory.version)
  }, [historyList, compareBaseItem, activeHistory])

  const isSectionMode = compareSectionTocId != null
  const isReady =
    compareMode && !loadingHistory && pendingCompareVersion == null && compareBaseItem != null

  // In section mode, move focus to the status banner once when focus sits on document.body.
  useEffect(() => {
    if (!isReady || !isSectionMode || !compareSectionStatus) {
      if (!compareMode || !isSectionMode) focusedSectionKeyRef.current = null
      return
    }
    const key = `${compareBaseItem.version}:${activeHistory?.version ?? ''}:${compareSectionTocId}`
    if (focusedSectionKeyRef.current === key) return
    focusedSectionKeyRef.current = key

    if (document.activeElement === document.body) {
      containerRef.current?.focus({ preventScroll: true })
    }
  }, [
    isReady,
    isSectionMode,
    compareMode,
    compareSectionStatus,
    compareBaseItem,
    activeHistory?.version,
    compareSectionTocId
  ])

  if (!isReady) return null

  const sinceStamp = compareSince ? formatBannerInstant(compareSince) : ''
  const baseStamp = formatBannerInstant(compareBaseItem.createdAt)
  const contributorSuffix =
    contributorCount > 0
      ? ` · ${contributorCount} ${contributorCount === 1 ? 'contributor' : 'contributors'}`
      : ''
  const coarseNote = compareCoarse
    ? 'Very large difference — some parts are shown as combined blocks.'
    : null

  let title: string | null = null
  let detail: string | null = null

  if (isSectionMode) {
    if (!compareSectionStatus) return null
    const windowLabel = compareSince
      ? `since you left${sinceStamp ? ` (${sinceStamp})` : ''}`
      : `since ${baseStamp}`
    const headingPrefix = compareSectionHeadingText ? `${compareSectionHeadingText} — ` : ''

    switch (compareSectionStatus) {
      case 'changed':
        title = `${headingPrefix}This section changed ${windowLabel}${contributorSuffix}`
        break
      case 'unchanged':
        title = `${headingPrefix}This section did not change ${windowLabel}.`
        break
      case 'subheadings-only':
        title = `${headingPrefix}Only its sub-headings changed ${windowLabel}.`
        break
      case 'not-in-baseline':
        title = `${headingPrefix}This section has no match in the version from ${
          compareSince ? 'when you left' : baseStamp
        }. History shows the whole document.`
        break
      case 'not-in-latest':
        title = 'History cannot find this section in the latest saved version.'
        break
      default: {
        const _exhaustive: never = compareSectionStatus
        return _exhaustive
      }
    }
    detail = `The Versions list shows who saved anywhere in the document.${coarseNote ? ` ${coarseNote}` : ''}`
  } else if (compareSince) {
    title = `Changes since you left${sinceStamp ? ` (${sinceStamp})` : ''}${contributorSuffix}`
    detail = coarseNote
  } else if (coarseNote) {
    title = coarseNote
  }

  if (!title) return null

  return (
    <div
      ref={isSectionMode ? containerRef : undefined}
      tabIndex={isSectionMode ? -1 : undefined}
      className="history-compare-banner border-base-300 bg-base-100 shrink-0 border-b px-3 py-2 focus:outline-none print:hidden">
      <Banner
        tone="info"
        title={title}
        actions={
          isSectionMode ? (
            <Button variant="quiet" onClick={showWholeDocument}>
              Show whole document
            </Button>
          ) : undefined
        }>
        {detail ? <p className="text-base-content/70 text-xs">{detail}</p> : null}
      </Banner>
    </div>
  )
}
