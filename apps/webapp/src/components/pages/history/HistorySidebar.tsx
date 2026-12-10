import Button from '@components/ui/Button'
import CloseButton from '@components/ui/CloseButton'
import { EmptyState } from '@components/ui/EmptyState'
import { PanelTabBar, type PanelTabOption } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { useHistoryStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useCallback, useId, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { HistoryAuthorsBody } from './components/HistoryAuthorsBody'
import { HistorySectionScopeBar } from './components/HistorySectionScopeBar'
import { HistorySidebarBody } from './components/HistorySidebarBody'
import { HistorySidebarSkeleton } from './components/HistorySidebarSkeleton'
import { formatSectionCoverageFallbackNote } from './helpers'
import { historySession } from './historySession'
import { useHistorySidebarRows } from './hooks/useHistorySidebarRows'
import { HISTORY_SIDEBAR_VIRTUALIZE_THRESHOLD } from './types'

function SidebarHeader({ subtitle, onClose }: { subtitle: string | null; onClose?: () => void }) {
  return (
    <header className="border-base-300 bg-base-200 sticky top-0 z-10 flex shrink-0 items-start gap-2 border-b px-3 py-3">
      <div className="min-w-0 flex-1">
        <h2 className="text-base-content text-base font-semibold">Version History</h2>
        {subtitle === null ? (
          <div className="mt-0.5 flex h-5 items-center">
            <div className="skeleton h-3 w-20" />
          </div>
        ) : (
          <p className="text-base-content/60 text-meta mt-0.5">{subtitle}</p>
        )}
      </div>
      {onClose && (
        <CloseButton
          onClick={onClose}
          size="sm"
          iconSize={20}
          aria-label="Close history"
          className="-mt-1 -mr-1 shrink-0 max-md:min-h-11 max-md:min-w-11"
        />
      )}
    </header>
  )
}

function SidebarFrame({
  className,
  subtitle,
  onClose,
  children
}: {
  className?: string
  subtitle: string | null
  onClose?: () => void
  children: ReactNode
}) {
  return (
    <div
      className={twMerge(
        'sidebar bg-base-200 border-base-300 h-full min-h-0 w-[25%] max-w-96 min-w-72 shrink-0 border-l',
        className
      )}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden motion-safe:animate-[doc-content-in_200ms_ease-out_both]">
        <SidebarHeader subtitle={subtitle} onClose={onClose} />
        {children}
      </div>
    </div>
  )
}

function HistoryVersionsPanel({
  variant,
  onClose
}: {
  variant: 'desktop' | 'mobile'
  onClose?: () => void
}) {
  const { historyHasMore, timelineStatus, timelineHasMore, coverage, oldestTrackedVersion } =
    useHistoryStore(
      useShallow((s) => ({
        historyHasMore: s.pagination.hasMore,
        timelineStatus: s.sectionScope.timelineStatus,
        timelineHasMore: s.sectionScope.timelineHasMore,
        coverage: s.sectionScope.coverage,
        oldestTrackedVersion: s.sectionScope.oldestTrackedVersion
      }))
    )

  const {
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
  } = useHistorySidebarRows()

  const isSectionScoped = sectionTocId != null

  const showAllVersions = useCallback(() => {
    historySession.setSectionSidebarFilter('all')
  }, [])

  const handleSelectVersion = useCallback(
    (version: number) => {
      const isMobile = variant === 'mobile'
      if (isSectionEditLog) {
        const entry = useHistoryStore
          .getState()
          .sectionScope.timelineEntries.find((item) => item.version === version)
        if (!entry) return
        if (isMobile) onClose?.()
        historySession.inspectSectionEdit(entry, isMobile ? { awaitDismiss: true } : undefined)
        return
      }

      // Desktop compare: a row click reassigns A. Mobile compare picks A in the
      // sheet; this drawer always watches B.
      if (!isMobile && useHistoryStore.getState().compare.active) {
        historySession.compare({ kind: 'pick-base', version })
        return
      }
      // Mobile drawer closes via `useHistoryDismiss` (#639): wait for its async
      // `history.back()` pop to land before rewriting the URL hash.
      if (isMobile) onClose?.()
      historySession.watch(version, isMobile ? { awaitDismiss: true } : undefined)
      if (!isMobile) onClose?.()
    },
    [isSectionEditLog, variant, onClose]
  )

  const isTimelineLoading =
    isSectionEditLog && (timelineStatus === 'loading' || timelineStatus === 'idle')

  const showCoverageBody =
    coverage === 'partial-unprinted' || coverage === 'format-mismatch' || coverage === 'unprinted'
      ? formatSectionCoverageFallbackNote(oldestTrackedVersion, historyList, timelineEntries)
      : undefined

  const activeHasMore = isSectionEditLog ? timelineHasMore : historyHasMore
  const activeCount = isSectionEditLog ? timelineEntries.length : historyList.length

  return (
    <>
      {isSectionScoped && (
        <HistorySectionScopeBar
          value={sidebarFilter}
          onChange={historySession.setSectionSidebarFilter}
          variant={variant}
        />
      )}

      {isTimelineLoading ? (
        <HistorySidebarSkeleton
          tabs={false}
          sectionScoped={false}
          showLatestBadge={false}
          variant={variant}
        />
      ) : isSectionEditLog && timelineEntries.length === 0 ? (
        <EmptyState
          icon={Icons.history}
          title={
            timelineStatus === 'degraded'
              ? "Couldn't load section edits."
              : 'No tracked edits to this section.'
          }
          body={
            timelineStatus === 'degraded'
              ? "Use All versions to browse and compare this document's history."
              : showCoverageBody
          }
          action={
            <Button variant="quiet" onClick={showAllVersions}>
              Show all versions
            </Button>
          }
          className="flex-1 justify-center"
        />
      ) : (
        <HistorySidebarBody
          rows={rows}
          hasMore={activeHasMore}
          onShowOlder={
            isSectionEditLog ? historySession.loadOlderSectionEdits : historySession.loadOlder
          }
          // Virtualize while more pages exist, so one Show older press does not swap trees.
          virtualize={
            variant === 'desktop' &&
            (activeHasMore || activeCount >= HISTORY_SIDEBAR_VIRTUALIZE_THRESHOLD)
          }
          activeVersion={activeVersion}
          latestVersion={historyList[0].version}
          openDays={openDays}
          onToggleDay={toggleDay}
          onToggleSession={toggleSession}
          disableActivePick={!isSectionEditLog && variant === 'desktop' && compareActive}
          sectionEditLog={isSectionEditLog}
          highlightedVersions={isSectionEditLog ? highlightedVersions : undefined}
          changeKindByVersion={isSectionEditLog ? changeKindByVersion : undefined}
          sectionEditedVersions={
            !isSectionEditLog && isSectionScoped ? sectionEditedVersions : undefined
          }
          onSelectVersion={handleSelectVersion}
        />
      )}
    </>
  )
}

type HistoryTab = 'Versions' | 'Authors'
const HISTORY_TABS: readonly PanelTabOption<HistoryTab>[] = [
  { label: 'Versions' },
  { label: 'Authors' }
]

const HistorySidebar = ({
  className,
  onClose,
  variant = 'desktop'
}: {
  className?: string
  onClose?: () => void
  variant?: 'desktop' | 'mobile'
}) => {
  const {
    loadingHistory,
    historyCount,
    historyHasMore,
    isSectionScoped,
    isSectionEditLog,
    timelineStatus,
    timelineCount,
    timelineHasMore
  } = useHistoryStore(
    useShallow((s) => {
      const sectionScoped = s.sectionScope.tocId != null
      return {
        loadingHistory: s.loading,
        historyCount: s.list.length,
        historyHasMore: s.pagination.hasMore,
        isSectionScoped: sectionScoped,
        isSectionEditLog: sectionScoped && s.sectionScope.sidebarFilter === 'section',
        timelineStatus: s.sectionScope.timelineStatus,
        timelineCount: s.sectionScope.timelineEntries.length,
        timelineHasMore: s.sectionScope.timelineHasMore
      }
    })
  )
  const [tab, setTab] = useState<HistoryTab>('Versions')
  const tabIdPrefix = useId()
  const tabPanelId = `${tabIdPrefix}-panel`

  // The loader sits inside the real frame, so the swap to rows moves nothing.
  if (loadingHistory && historyCount === 0) {
    return (
      <SidebarFrame className={className} subtitle={null} onClose={onClose}>
        <HistorySidebarSkeleton
          tabs={variant === 'desktop'}
          sectionScoped={isSectionScoped}
          variant={variant}
        />
      </SidebarFrame>
    )
  }

  if (historyCount === 0) {
    return (
      <SidebarFrame className={className} subtitle="0 versions" onClose={onClose}>
        <EmptyState
          icon={Icons.history}
          title="No versions yet."
          body="Saved revisions will appear here when you or collaborators edit this document."
          className="flex-1 justify-center"
        />
      </SidebarFrame>
    )
  }

  const isTimelineLoading =
    isSectionEditLog && (timelineStatus === 'loading' || timelineStatus === 'idle')

  let subtitle: string | null
  if (isSectionEditLog) {
    if (isTimelineLoading) {
      subtitle = null
    } else if (timelineCount === 0) {
      subtitle = 'No edits to this section'
    } else {
      subtitle = timelineHasMore
        ? `${timelineCount}+ edits to this section`
        : `${timelineCount} edit${timelineCount !== 1 ? 's' : ''} to this section`
    }
  } else {
    subtitle = historyHasMore
      ? `${historyCount}+ versions`
      : `${historyCount} version${historyCount !== 1 ? 's' : ''}`
  }

  return (
    <SidebarFrame className={className} subtitle={subtitle} onClose={onClose}>
      {/* Desktop only: Authors needs a roster that does not fit the mobile drawer.
          Compare marks now mount on mobile; this tab stays desktop until designed. */}
      {variant === 'desktop' ? (
        <>
          <PanelTabBar
            tabs={HISTORY_TABS}
            activeTab={tab}
            onSelect={setTab}
            idPrefix={tabIdPrefix}
            panelId={tabPanelId}
            variant="underline"
          />
          <div
            role="tabpanel"
            id={tabPanelId}
            aria-labelledby={`${tabIdPrefix}-tab-${tab === 'Versions' ? 0 : 1}`}
            className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {tab === 'Authors' ? (
              <HistoryAuthorsBody />
            ) : (
              <HistoryVersionsPanel variant={variant} onClose={onClose} />
            )}
          </div>
        </>
      ) : (
        <HistoryVersionsPanel variant={variant} onClose={onClose} />
      )}
    </SidebarFrame>
  )
}

export default HistorySidebar
