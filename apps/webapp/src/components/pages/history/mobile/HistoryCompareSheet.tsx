import { SheetLayout } from '@components/SheetLayout'
import { EmptyState } from '@components/ui/EmptyState'
import { Icons } from '@icons'
import { useHistoryStore, useSheetStore } from '@stores'
import { useCallback } from 'react'

import { HistorySidebarBody } from '../components/HistorySidebarBody'
import { historySession } from '../historySession'
import { useHistorySidebarRows } from '../hooks/useHistorySidebarRows'
import { HISTORY_SIDEBAR_VIRTUALIZE_THRESHOLD } from '../types'

/** Mobile compare picker. Tap sets A and closes. The viewed version is not a pick. */
export default function HistoryCompareSheet() {
  const close = useSheetStore((state) => state.closeSheet)
  const historyHasMore = useHistoryStore((state) => state.pagination.hasMore)
  const {
    historyList,
    activeVersion,
    rows,
    openDays,
    toggleDay,
    toggleSession,
    sectionEditedVersions
  } = useHistorySidebarRows({ forceAllVersions: true })

  const handleSelectVersion = useCallback(
    (version: number) => {
      if (useHistoryStore.getState().active?.version === version) return
      historySession.compare({ kind: 'pick-base', version })
      close()
    },
    [close]
  )

  return (
    <SheetLayout title="Compare with" onClose={close} fillHeight bodyClassName="overflow-hidden">
      {historyList.length === 0 ? (
        <EmptyState
          icon={Icons.history}
          title="No versions yet."
          body="Saved revisions will appear here when you or collaborators edit this document."
          className="flex-1 justify-center"
        />
      ) : (
        <HistorySidebarBody
          rows={rows}
          hasMore={historyHasMore}
          onShowOlder={historySession.loadOlder}
          virtualize={historyHasMore || historyList.length >= HISTORY_SIDEBAR_VIRTUALIZE_THRESHOLD}
          activeVersion={activeVersion}
          latestVersion={historyList[0].version}
          openDays={openDays}
          onToggleDay={toggleDay}
          onToggleSession={toggleSession}
          comparePick
          sectionEditedVersions={sectionEditedVersions}
          onSelectVersion={handleSelectVersion}
        />
      )}
    </SheetLayout>
  )
}
