import { useAuthStore, useHistoryStore, useStore } from '@stores'
import { selectCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { openHistoryRestoreConfirm } from '../components/historyRestoreConfirm'
import {
  canCopyActiveSectionFromState,
  countVersionsAfter,
  resolveVersionMetadata
} from '../helpers'
import { historySession } from '../historySession'

export const useVersionRestore = () => {
  const userId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) => selectDocumentEditingLocked(state.settings, userId))
  const { pendingWatchVersion, restoring } = useHistoryStore(
    useShallow((s) => ({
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
    if (!allowRestore || shownRef.current) return
    const state = useHistoryStore.getState()
    const active = state.active
    if (!active?.version || state.pendingWatchVersion != null) return
    shownRef.current = true
    const workspace = useStore.getState().settings
    const isSectionScoped = state.sectionScope.tocId != null
    const showCopySectionHint =
      !workspace.editor.isMobile && canCopyActiveSectionFromState(state, workspace)
    const resolvedActive = resolveVersionMetadata(
      active,
      state.list,
      state.sectionScope.timelineEntries
    )
    openHistoryRestoreConfirm({
      createdAt: resolvedActive?.createdAt ?? active.createdAt,
      newerCount: countVersionsAfter(state.list, active.version),
      isSectionScoped,
      showCopySectionHint,
      onConfirm: () => confirmRef.current(),
      onDismiss: () => {
        shownRef.current = false
      }
    })
  }, [allowRestore])

  return { requestRestore, restoring, canRestore, allowRestore }
}
