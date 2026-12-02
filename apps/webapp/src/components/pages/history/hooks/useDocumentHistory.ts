import { parseHistoryHash } from '@components/pages/history/historyShareUrl'
import { sendHistoryListRequest } from '@components/pages/history/historyStatelessWire'
import { useStore } from '@stores'
import { useCallback } from 'react'

export const useDocumentHistory = () => {
  const documentId = useStore((state) => state.settings.metadata?.documentId)

  const fetchHistory = useCallback(() => {
    const state = useStore.getState()
    const hocuspocusProvider = state.settings.hocuspocusProvider
    if (!hocuspocusProvider) return
    // A silent reply that never landed would latch the flag and make this foreground
    // list return early without hydrating — spinner up, nothing behind it.
    state.setSilentListRefresh(false)
    state.setLoadingHistory(true)

    const pendingSince =
      state.pendingCompare?.documentId === documentId
        ? state.pendingCompare.since
        : typeof window !== 'undefined'
          ? parseHistoryHash(window.location.hash).since
          : null

    sendHistoryListRequest(hocuspocusProvider, documentId, {
      since: pendingSince
    })
  }, [documentId])

  return { fetchHistory }
}
