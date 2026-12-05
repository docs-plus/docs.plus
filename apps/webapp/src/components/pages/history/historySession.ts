import editorConfig from '@components/TipTap/TipTap'
import * as toast from '@components/toast'
import {
  createInitialHistoryState,
  INITIAL_HISTORY_COMPARE,
  registerHistorySignOutCleanup,
  useHistoryStore,
  useStore
} from '@stores'
import { useEditor } from '@tiptap/react'
import { logger } from '@utils/logger'
import { shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { adaptHocuspocusProvider } from '@utils/providerStatelessRouter'
import { useCallback, useEffect, useLayoutEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'

import {
  bindHistoryDecodeCache,
  clearHistoryDecodeCache,
  type DecodedHistoryVersion,
  decodeHistorySnapshot
} from './historyDecodeCache'
import { parseHistoryHash } from './historyShareUrl'
import { useHistoryCompareDecorations } from './hooks/useHistoryCompareDecorations'
import { useHistoryPendingCompare } from './hooks/useHistoryPendingCompare'
import {
  createHistorySessionController,
  exitHistoryView,
  HISTORY_RESTORE_TIMEOUT_MS,
  type HistoryCompareAction,
  type HistorySessionController,
  type InternalHistorySessionController
} from './session/controller'
import { applyDecodedToEditor, HISTORY_DECODE_FAILED_MESSAGE } from './session/wireHandlers'

export {
  createHistorySessionController,
  type DecodedHistoryVersion,
  HISTORY_RESTORE_TIMEOUT_MS,
  type HistoryCompareAction,
  type HistorySessionController
}

export function resetHistorySessionForMount(documentId: string | undefined): void {
  bindHistoryDecodeCache(documentId)
  useHistoryStore.setState((s) => {
    const keepPending =
      s.pendingCompare && (!documentId || s.pendingCompare.documentId === documentId)
        ? s.pendingCompare
        : null
    return createInitialHistoryState({
      editor: s.editor,
      pendingCompare: keepPending
    })
  })
}

function clearHistorySessionOnUnmount(): void {
  const leavingHistory =
    typeof window !== 'undefined' && !parseHistoryHash(window.location.hash).isHistory
  useHistoryStore.setState((s) =>
    createInitialHistoryState({
      editor: null,
      pendingCompare: leavingHistory ? null : s.pendingCompare
    })
  )
  clearHistoryDecodeCache()
}

let activeSessionController: InternalHistorySessionController | null = null

registerHistorySignOutCleanup(() => {
  activeSessionController?.dispose()
  activeSessionController = null
})

export const historySession: HistorySessionController = {
  watch(version, options) {
    activeSessionController?.watch(version, options)
  },
  loadOlder() {
    activeSessionController?.loadOlder()
  },
  compare(action) {
    if (activeSessionController) {
      activeSessionController.compare(action)
      return
    }
    if (action.kind === 'exit') {
      useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
    } else if (action.kind === 'show-whole-doc') {
      useHistoryStore.setState((s) => ({ compare: { ...s.compare, sectionTocId: null } }))
    }
  },
  restore() {
    activeSessionController?.restore()
  },
  exit() {
    if (activeSessionController) {
      activeSessionController.exit()
      return
    }
    exitHistoryView()
  },
  decode: decodeHistorySnapshot
}

/**
 * Single lifecycle hook called once by `DesktopHistory` and `MobileHistory`:
 * creates the read-only TipTap host, binds the stateless controller, hydrates the
 * active snapshot once the editor mounts, and wires pending-compare & diff decorations.
 */
export function useHistorySession(): void {
  const { hocuspocusProvider, documentId, providerSyncing, providerStatus } = useStore(
    useShallow((s) => ({
      hocuspocusProvider: s.settings.hocuspocusProvider,
      documentId: s.settings.metadata?.documentId,
      providerSyncing: s.settings.editor.providerSyncing,
      providerStatus: s.settings.providerStatus
    }))
  )

  const { storeEditor, active, loading, pendingWatchVersion } = useHistoryStore(
    useShallow((s) => ({
      storeEditor: s.editor,
      active: s.active,
      loading: s.loading,
      pendingWatchVersion: s.pendingWatchVersion
    }))
  )

  // Namespaced fold key so snapshot hydration never prunes the live document's saved folds.
  const editor = useEditor(
    editorConfig({ editable: false, docName: `history:${documentId ?? 'pending'}` }),
    [documentId]
  )

  useEffect(() => {
    if (editor) useHistoryStore.setState({ editor })
    return () => {
      if (useHistoryStore.getState().editor === editor) {
        useHistoryStore.setState({ editor: null })
      }
    }
  }, [editor])

  useEffect(() => () => clearHistorySessionOnUnmount(), [])

  useLayoutEffect(() => {
    resetHistorySessionForMount(documentId)
  }, [hocuspocusProvider, documentId])

  useLayoutEffect(() => {
    if (!providerSyncing) return
    if (!shouldShowSyncErrorWhileLoading(providerStatus)) return
    useHistoryStore.setState({ loading: false })
  }, [providerSyncing, providerStatus])

  useLayoutEffect(() => {
    if (!hocuspocusProvider) return
    const controller = createHistorySessionController({
      statelessPort: adaptHocuspocusProvider(hocuspocusProvider)
    })
    activeSessionController = controller

    // StrictMode replays in the same tick; deferring lets cleanup cancel the first send.
    const listTimer = setTimeout(() => controller.fetchList())

    return () => {
      clearTimeout(listTimer)
      controller.dispose()
      if (activeSessionController === controller) activeSessionController = null
    }
  }, [hocuspocusProvider])

  useEffect(() => {
    if (!loading || pendingWatchVersion != null || !active?.data || !storeEditor) return
    const result = applyDecodedToEditor(storeEditor, active)
    if (result === 'decode_failed') {
      logger.error('History: decode_failed when applying active (editor became ready)')
      toast.Error(HISTORY_DECODE_FAILED_MESSAGE)
      useHistoryStore.setState({ loading: false })
      return
    }
    if (result === 'applied') useHistoryStore.setState({ loading: false })
  }, [storeEditor, active, loading, pendingWatchVersion])

  const getController = useCallback(() => activeSessionController, [])
  useHistoryPendingCompare({ documentId, providerKey: hocuspocusProvider, getController })
  useHistoryCompareDecorations()
}
