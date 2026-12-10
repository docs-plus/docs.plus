import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import Button from '@components/ui/Button'
import { ScrollArea } from '@components/ui/ScrollArea'
import { useHistoryStore, useStore } from '@stores'
import { useEffect, useMemo, useRef } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { useShallow } from 'zustand/react/shallow'

import { formatSectionCoverageFallbackNote } from '../helpers'
import { historySession } from '../historySession'
import type { HistorySidebarRowHandlers, SidebarRow } from '../types'
import { findActiveVersionRowIndex, sidebarRowKey } from '../utils/sidebarRows'
import { HistorySidebarRowItem } from './HistorySidebarRowItem'

type HistorySidebarBodyProps = HistorySidebarRowHandlers & {
  rows: SidebarRow[]
  virtualize: boolean
  hasMore?: boolean
  onShowOlder?: () => void
}

// Reads the store itself: a prop would change the memoized Virtuoso Footer and remount it.
function OlderVersionsButton({
  onShowOlder,
  sectionEditLog
}: {
  onShowOlder?: () => void
  sectionEditLog?: boolean
}) {
  const loading = useHistoryStore((state) =>
    sectionEditLog
      ? state.sectionScope.timelinePendingBefore != null
      : state.pagination.pendingOlderBefore != null
  )
  if (!onShowOlder) return null
  return (
    <div className="px-3 py-2">
      <Button
        variant="ghost"
        size="sm"
        className="w-full max-md:min-h-11"
        loading={loading}
        onClick={onShowOlder}>
        {sectionEditLog ? 'Load older edits' : 'Show older versions'}
      </Button>
    </div>
  )
}

function SectionCoverageFooter() {
  const { coverage, oldestTrackedVersion, timelineEntries, historyList } = useHistoryStore(
    useShallow((state) => ({
      coverage: state.sectionScope.coverage,
      oldestTrackedVersion: state.sectionScope.oldestTrackedVersion,
      timelineEntries: state.sectionScope.timelineEntries,
      historyList: state.list
    }))
  )

  if (coverage !== 'partial-unprinted' && coverage !== 'format-mismatch') return null

  const note = formatSectionCoverageFallbackNote(oldestTrackedVersion, historyList, timelineEntries)

  return (
    <div className="px-3 py-2" data-testid="history-section-coverage-footer">
      <div className="rounded-box border-base-300 bg-base-100 flex flex-col items-start gap-2 border p-3">
        <p className="text-base-content/70 text-xs">{note}</p>
        <Button variant="quiet" onClick={() => historySession.setSectionSidebarFilter('all')}>
          Show all versions
        </Button>
      </div>
    </div>
  )
}

function SidebarListFooter({
  hasMore,
  onShowOlder,
  sectionEditLog
}: {
  hasMore?: boolean
  onShowOlder?: () => void
  sectionEditLog?: boolean
}) {
  return (
    <>
      {hasMore ? (
        <OlderVersionsButton onShowOlder={onShowOlder} sectionEditLog={sectionEditLog} />
      ) : null}
      {sectionEditLog && !hasMore ? <SectionCoverageFooter /> : null}
    </>
  )
}

export function HistorySidebarBody({
  rows,
  virtualize,
  hasMore,
  onShowOlder,
  ...rowHandlers
}: HistorySidebarBodyProps) {
  const { version } = useHistoryHash()
  const documentId = useStore((state) => state.settings.metadata?.documentId)
  const sectionTocId = useHistoryStore((state) => state.sectionScope.tocId)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const listRootRef = useRef<HTMLDivElement>(null)
  const scrollGateRef = useRef<{ key: string | undefined; done: boolean }>({
    key: undefined,
    done: false
  })

  const firstHighlightedVersion = useMemo(() => {
    if (!rowHandlers.sectionEditLog || !rowHandlers.highlightedVersions) return null
    for (const v of rowHandlers.highlightedVersions) return v
    return null
  }, [rowHandlers.sectionEditLog, rowHandlers.highlightedVersions])

  const scrollGateKey = `${documentId ?? ''}:${sectionTocId ?? ''}:${rowHandlers.sectionEditLog ? 'section' : 'all'}`

  useEffect(() => {
    if (scrollGateRef.current.key !== scrollGateKey) {
      scrollGateRef.current = { key: scrollGateKey, done: false }
    }
    if (scrollGateRef.current.done || rows.length === 0) return

    const scrollTarget = firstHighlightedVersion ?? version ?? rowHandlers.activeVersion
    const index = findActiveVersionRowIndex(rows, scrollTarget)
    if (index < 0) return

    scrollGateRef.current.done = true

    if (virtualize) {
      virtuosoRef.current?.scrollToIndex({ index, align: 'start', behavior: 'auto' })
      return
    }

    listRootRef.current
      ?.querySelector(`[data-history-sidebar-row-index="${index}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'auto' })
  }, [scrollGateKey, virtualize, version, firstHighlightedVersion, rowHandlers.activeVersion, rows])

  const sectionEditLog = rowHandlers.sectionEditLog
  // A new Footer function each render is a new component type, so Virtuoso remounts it.
  const virtuosoComponents = useMemo(
    () =>
      hasMore || sectionEditLog
        ? {
            Footer: () => (
              <SidebarListFooter
                hasMore={hasMore}
                onShowOlder={onShowOlder}
                sectionEditLog={sectionEditLog}
              />
            )
          }
        : undefined,
    [hasMore, onShowOlder, sectionEditLog]
  )

  if (virtualize) {
    return (
      <div className="min-h-0 flex-1" data-testid="history-sidebar-virtualized">
        <Virtuoso
          ref={virtuosoRef}
          data={rows}
          className="scrollbar-custom h-full scrollbar-thin"
          style={{ height: '100%' }}
          increaseViewportBy={200}
          itemContent={(index, row) => (
            <div data-history-sidebar-row-index={index}>
              <HistorySidebarRowItem row={row} {...rowHandlers} />
            </div>
          )}
          components={virtuosoComponents}
        />
      </div>
    )
  }

  return (
    <ScrollArea
      ref={listRootRef}
      className="min-h-0 flex-1 !pt-0"
      scrollbarSize="thin"
      hideScrollbar
      data-testid="history-sidebar-static">
      {rows.map((row, index) => (
        <div key={sidebarRowKey(row, index)} data-history-sidebar-row-index={index}>
          <HistorySidebarRowItem row={row} {...rowHandlers} />
        </div>
      ))}
      <SidebarListFooter
        hasMore={hasMore}
        onShowOlder={onShowOlder}
        sectionEditLog={sectionEditLog}
      />
    </ScrollArea>
  )
}
