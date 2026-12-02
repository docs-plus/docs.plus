import { useStore } from '@stores'
import { shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { useLayoutEffect, useRef } from 'react'

import { resetHistorySessionForMount } from '../clearHistorySession'
import { useDocumentHistory } from './useDocumentHistory'
import { useHistoryEditorApplyWhenReady } from './useHistoryEditorApplyWhenReady'
import { useStatelessMessage } from './useStatelessMessage'

export const useHocuspocusStateless = () => {
  const hocuspocusProvider = useStore((state) => state.settings.hocuspocusProvider)
  const documentId = useStore((state) => state.settings.metadata?.documentId)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const providerStatus = useStore((state) => state.settings.providerStatus)
  const setLoadingHistory = useStore((state) => state.setLoadingHistory)
  const { handleStatelessMessage } = useStatelessMessage()
  const { fetchHistory } = useDocumentHistory()
  const sawDisconnectRef = useRef(false)

  useHistoryEditorApplyWhenReady()

  useLayoutEffect(() => {
    resetHistorySessionForMount()
  }, [hocuspocusProvider, documentId])

  useLayoutEffect(() => {
    if (!providerSyncing) return
    if (!shouldShowSyncErrorWhileLoading(providerStatus)) return
    setLoadingHistory(false)
  }, [providerSyncing, providerStatus, setLoadingHistory])

  useLayoutEffect(() => {
    if (!hocuspocusProvider) return
    sawDisconnectRef.current = useStore.getState().settings.providerStatus === 'offline'

    hocuspocusProvider.on('stateless', handleStatelessMessage)

    // A dropped socket loses any in-flight stateless replies; clear every slot so
    // retries on reconnect are never blocked by stale pending markers.
    const handleDisconnect = () => {
      sawDisconnectRef.current = true
      const state = useStore.getState()
      state.setPendingOlderBefore(null)
      state.setSilentListRefresh(false)
      state.setPendingWatchVersion(null)
      state.setPendingCompareVersion(null)
    }

    const handleConnect = () => {
      const state = useStore.getState()
      if (!sawDisconnectRef.current && state.historyList.length > 0) return
      sawDisconnectRef.current = false
      if (state.historyList.length === 0 || state.loadingHistory) {
        fetchHistory()
      }
    }

    hocuspocusProvider.on('disconnect', handleDisconnect)
    hocuspocusProvider.on('connect', handleConnect)

    // StrictMode replays this effect in the same tick, and the server refuses a second
    // list inside its cooldown. Deferring lets the replay's cleanup cancel the first send.
    const listTimer = setTimeout(fetchHistory)

    return () => {
      clearTimeout(listTimer)
      hocuspocusProvider.off('stateless', handleStatelessMessage)
      hocuspocusProvider.off('disconnect', handleDisconnect)
      hocuspocusProvider.off('connect', handleConnect)
    }
  }, [hocuspocusProvider, handleStatelessMessage, fetchHistory])
}
