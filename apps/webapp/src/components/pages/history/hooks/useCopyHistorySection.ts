import * as toast from '@components/toast'
import { useHistoryStore, useStore } from '@stores'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { canCopyActiveSectionFromState } from '../helpers'
import { copySectionToClipboard } from '../utils/copySectionSlice'

const SECTION_COPY_RESET_MS = 2000

export function useCopyHistorySection() {
  const { loading, pendingWatchVersion, editor, active, appliedVersion, sectionTocId } =
    useHistoryStore(
      useShallow((s) => ({
        loading: s.loading,
        pendingWatchVersion: s.pendingWatchVersion,
        editor: s.editor,
        active: s.active,
        appliedVersion: s.appliedVersion,
        sectionTocId: s.sectionScope.tocId
      }))
    )
  const { providerStatus, providerSyncing } = useStore(
    useShallow((s) => ({
      providerStatus: s.settings.providerStatus,
      providerSyncing: s.settings.editor.providerSyncing
    }))
  )

  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current != null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  const activeVersion = active?.version ?? null
  useEffect(() => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setCopied(false)
  }, [sectionTocId, activeVersion])

  const canCopy = useMemo(
    () =>
      canCopyActiveSectionFromState(
        {
          loading,
          pendingWatchVersion,
          editor,
          active,
          appliedVersion,
          sectionScope: { tocId: sectionTocId }
        },
        { providerStatus, editor: { providerSyncing } }
      ),
    [
      loading,
      pendingWatchVersion,
      editor,
      active,
      appliedVersion,
      sectionTocId,
      providerStatus,
      providerSyncing
    ]
  )

  const copy = useCallback(async () => {
    const state = useHistoryStore.getState()
    const workspace = useStore.getState().settings
    const tocId = state.sectionScope.tocId
    if (!tocId || !state.editor || !canCopyActiveSectionFromState(state, workspace)) {
      return
    }

    const result = await copySectionToClipboard(
      state.editor,
      tocId,
      state.sectionScope.includeSubheadings
    )
    if (!mountedRef.current) return

    if (result === 'rich' || result === 'plain') {
      if (timerRef.current != null) clearTimeout(timerRef.current)
      setCopied(true)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setCopied(false)
      }, SECTION_COPY_RESET_MS)

      if (result === 'rich') toast.Success('Section copied')
      else toast.Info('Section copied as plain text')
      return
    }

    toast.Error('Could not copy section')
  }, [])

  return { canCopy, copied, copy }
}
