import { sendHistoryWatchRequest } from '@components/pages/history/historyStatelessWire'
import { useStore } from '@stores'
import { useCallback } from 'react'

export interface EnterCompareOptions {
  since?: string | null
  sectionTocId?: string | null
  returnToHeadingChatTocId?: string | null
}

/**
 * Granular compare-base selector used by `HistorySidebar` so sidebar rows do not
 * subscribe to `historyList`, `activeHistory`, or stepper state.
 */
export const useSelectCompareBase = () => {
  return useCallback((version: number, options?: { keepSince?: boolean }) => {
    const state = useStore.getState()
    const hocuspocusProvider = state.settings.hocuspocusProvider
    if (!hocuspocusProvider) return
    if (state.activeHistory?.version === version) return
    if (!options?.keepSince) {
      state.setCompareSince(null)
    }
    state.setPendingCompareVersion(version)
    sendHistoryWatchRequest(hocuspocusProvider, version, state.settings.metadata?.documentId)
  }, [])
}

/**
 * Granular compare-entry callback for callers (such as `HistoryCompareSheet`) that do
 * not need reactive subscriptions to `historyList`, `activeHistory`, or compare state.
 */
export const useEnterCompare = () => {
  const selectCompareBase = useSelectCompareBase()
  return useCallback(
    (version: number, options?: EnterCompareOptions) => {
      const state = useStore.getState()
      if (!state.settings.hocuspocusProvider) return false
      if (state.activeHistory?.version === version) return false
      state.setCompareMode(true)
      state.setCompareSince(options?.since ?? null)
      state.setCompareSectionTocId(options?.sectionTocId ?? null)
      if (options?.returnToHeadingChatTocId !== undefined) {
        state.setReturnToHeadingChatTocId(options.returnToHeadingChatTocId)
      }
      selectCompareBase(version, { keepSince: options?.since != null })
      return true
    },
    [selectCompareBase]
  )
}

/**
 * Compare picks a second version (A) to diff the viewed one (B) against. A rides its own
 * watch slot, so the viewer's version is never replaced. Replies echo the version, which
 * tells the two slots apart.
 */
export const useHistoryCompare = () => {
  const activeHistory = useStore((state) => state.activeHistory)
  const historyList = useStore((state) => state.historyList)
  const compareMode = useStore((state) => state.compareMode)
  const compareBaseItem = useStore((state) => state.compareBaseItem)
  const pendingWatchVersion = useStore((state) => state.pendingWatchVersion)
  const pendingCompareVersion = useStore((state) => state.pendingCompareVersion)
  const selectCompareBase = useSelectCompareBase()
  const enterCompare = useEnterCompare()

  const activeIndex = activeHistory
    ? historyList.findIndex((item) => item.version === activeHistory.version)
    : -1
  const previousEntry = activeIndex >= 0 ? historyList[activeIndex + 1] : undefined
  const canCompare = pendingWatchVersion == null && Boolean(previousEntry)

  const exitCompare = useCallback(() => {
    useStore.getState().resetCompare()
  }, [])

  const toggleCompare = useCallback(() => {
    if (useStore.getState().compareMode) {
      exitCompare()
      return
    }
    if (!previousEntry) return
    enterCompare(previousEntry.version)
  }, [enterCompare, exitCompare, previousEntry])

  return {
    compareMode,
    compareBaseItem,
    pendingCompareVersion,
    canCompare,
    toggleCompare,
    enterCompare,
    selectCompareBase,
    exitCompare
  }
}
