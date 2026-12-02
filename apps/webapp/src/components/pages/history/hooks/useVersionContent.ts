import { replaceHistoryHashVersion } from '@components/pages/history/historyShareUrl'
import { sendHistoryWatchRequest } from '@components/pages/history/historyStatelessWire'
import { useStore } from '@stores'
import { useCallback } from 'react'

export type WatchVersionContentOptions = {
  /** When false, keep `#history` without `?version=` (initial plain history load). */
  updateUrl?: boolean
}

export const useVersionContent = () => {
  const documentId = useStore((state) => state.settings.metadata?.documentId)

  const setLoadingHistory = useStore((state) => state.setLoadingHistory)
  const setPendingWatchVersion = useStore((state) => state.setPendingWatchVersion)

  const watchVersionContent = useCallback(
    (version: number, options: WatchVersionContentOptions = {}) => {
      const state = useStore.getState()
      const hocuspocusProvider = state.settings.hocuspocusProvider
      if (!hocuspocusProvider) return

      // Mobile drawer watches B while compare may be active; never allow B === A.
      if (
        state.compareMode &&
        (state.compareBaseItem?.version === version || state.pendingCompareVersion === version)
      ) {
        state.resetCompare()
      }

      const { updateUrl = true } = options
      setPendingWatchVersion(version)
      setLoadingHistory(true)
      if (updateUrl) {
        replaceHistoryHashVersion(version)
      }

      sendHistoryWatchRequest(hocuspocusProvider, version, documentId)
    },
    [documentId, setLoadingHistory, setPendingWatchVersion]
  )

  return { watchVersionContent }
}
