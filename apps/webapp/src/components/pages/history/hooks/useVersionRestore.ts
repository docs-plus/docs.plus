import { useAuthStore, useHistoryStore, useStore } from '@stores'
import { selectCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { openHistoryRestoreConfirm } from '../components/historyRestoreConfirm'
import { countVersionsAfter } from '../helpers'
import { historySession } from '../historySession'

export const useVersionRestore = () => {
  const userId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) => selectDocumentEditingLocked(state.settings, userId))
  const { activeHistory, pendingWatchVersion, restoring } = useHistoryStore(
    useShallow((s) => ({
      activeHistory: s.active,
      pendingWatchVersion: s.pendingWatchVersion,
      restoring: s.restoring
    }))
  )

  // Same gates as history.revert: signed-in writer, not locked.
  const allowRestore = Boolean(userId) && !editingLocked

  // Set while the confirm this hook opened is up, so only our own confirm is closed.
  const shownRef = useRef(false)

  // Runs when Restore stops being allowed and on unmount. A leftover confirm would
  // no-op and look like Restore ran.
  useEffect(
    () => () => {
      if (!shownRef.current) return
      shownRef.current = false
      useStore.getState().closeDialog()
    },
    [allowRestore]
  )

  const canRestore = allowRestore && pendingWatchVersion == null && !restoring

  const confirmRestore = useCallback(() => {
    if (!allowRestore) return
    historySession.restore()
  }, [allowRestore])

  // GlobalDialog keeps the element it opened with, so the confirm reads the latest
  // `confirmRestore` through a ref.
  const confirmRef = useRef(confirmRestore)
  useLayoutEffect(() => {
    confirmRef.current = confirmRestore
  })

  const requestRestore = useCallback(() => {
    if (!allowRestore) return
    if (!activeHistory?.version) return
    if (pendingWatchVersion != null) return
    if (shownRef.current) return
    shownRef.current = true
    openHistoryRestoreConfirm({
      createdAt: activeHistory.createdAt,
      newerCount: countVersionsAfter(useHistoryStore.getState().list, activeHistory.version),
      onConfirm: () => confirmRef.current(),
      onDismiss: () => {
        shownRef.current = false
      }
    })
  }, [activeHistory, allowRestore, pendingWatchVersion])

  return { requestRestore, restoring, canRestore, allowRestore }
}
