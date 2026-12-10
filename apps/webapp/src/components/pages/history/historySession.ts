import editorConfig from '@components/TipTap/TipTap'
import { sectionChanges } from '@services/sectionChanges'
import {
  createInitialHistoryState,
  exitCompareState,
  type HistorySessionState,
  INITIAL_HISTORY_SECTION_SCOPE,
  registerHistorySignOutCleanup,
  setSectionSidebarFilterState,
  toggleSectionSubheadingsState,
  useAuthStore,
  useHistoryStore,
  useStore
} from '@stores'
import { useEditor } from '@tiptap/react'
import { shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { adaptHocuspocusProvider } from '@utils/providerStatelessRouter'
import { useEffect, useLayoutEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'

import {
  bindHistoryDecodeCache,
  clearHistoryDecodeCache,
  decodeHistorySnapshot
} from './historyDecodeCache'
import { parseHistoryHash, readEffectiveHistoryVersion, useHistoryHash } from './historyShareUrl'
import { useHistoryCompareDecorations } from './hooks/useHistoryCompareDecorations'
import {
  clearSectionScopeState,
  createHistorySessionController,
  exitHistoryView,
  type HistorySessionController,
  type InternalHistorySessionController
} from './session/controller'
import { SECTION_TIMELINE_TIMEOUT_MS } from './session/sectionTimeline'
import { applySnapshotToEditor, hasHistoryItemApplyFailed } from './session/snapshotApply'

export { createHistorySessionController, SECTION_TIMELINE_TIMEOUT_MS }

function computeMountHistoryState(
  prev: HistorySessionState,
  documentId: string | undefined,
  rawHash: string,
  rawSearch: string
): HistorySessionState {
  const hashParsed = parseHistoryHash(rawHash)
  const hashSection = hashParsed.section
  const effectiveVersion = readEffectiveHistoryVersion(rawHash, rawSearch, hashParsed)

  const keepPending =
    prev.pendingCompare &&
    (!documentId || prev.pendingCompare.documentId === documentId) &&
    !(
      prev.pendingCompare.kind === 'section' &&
      hashSection &&
      prev.pendingCompare.tocId !== hashSection
    )
      ? prev.pendingCompare
      : null

  const keepExistingScope =
    Boolean(prev.sectionScope.tocId) &&
    (!documentId ||
      prev.sectionScope.documentId == null ||
      prev.sectionScope.documentId === documentId) &&
    (!hashSection || hashSection === prev.sectionScope.tocId)

  const sectionScope = keepExistingScope
    ? {
        ...INITIAL_HISTORY_SECTION_SCOPE,
        documentId: prev.sectionScope.documentId ?? documentId ?? null,
        tocId: prev.sectionScope.tocId,
        headingText: prev.sectionScope.headingText
      }
    : hashSection
      ? { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: documentId ?? null, tocId: hashSection }
      : INITIAL_HISTORY_SECTION_SCOPE

  // On cold reload (`⌘R`) or Back→Forward on `#history?section=<tocId>` without an explicit
  // version, seed a section pendingCompare so signed-in readers still get `Last left` diff.
  const pendingCompare =
    keepPending ??
    (hashSection &&
    effectiveVersion == null &&
    !hashParsed.versionQueryInvalid &&
    !hashParsed.compareSince &&
    documentId
      ? { kind: 'section' as const, documentId, tocId: hashSection, since: null }
      : null)

  const returnToHeadingChat =
    prev.returnToHeadingChat && (!documentId || prev.returnToHeadingChat.documentId === documentId)
      ? prev.returnToHeadingChat
      : null

  return createInitialHistoryState({
    editor: prev.editor,
    pendingCompare,
    sectionScope,
    returnToHeadingChat
  })
}

export function resetHistorySessionForMount(documentId: string | undefined): void {
  bindHistoryDecodeCache(documentId)
  const rawHash = typeof window !== 'undefined' ? window.location.hash : ''
  const rawSearch = typeof window !== 'undefined' ? window.location.search : ''
  useHistoryStore.setState((s) => computeMountHistoryState(s, documentId, rawHash, rawSearch))
}

export function clearHistorySessionOnUnmount(): void {
  const leavingHistory =
    typeof window !== 'undefined' && !parseHistoryHash(window.location.hash).isHistory
  useHistoryStore.setState((s) =>
    createInitialHistoryState({
      editor: null,
      pendingCompare: leavingHistory ? null : s.pendingCompare,
      sectionScope: leavingHistory ? INITIAL_HISTORY_SECTION_SCOPE : s.sectionScope,
      returnToHeadingChat: leavingHistory ? null : s.returnToHeadingChat,
      pendingReturnToc: s.pendingReturnToc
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
  loadOlderSectionEdits() {
    activeSessionController?.loadOlderSectionEdits()
  },
  setSectionSidebarFilter(filter) {
    if (activeSessionController) {
      activeSessionController.setSectionSidebarFilter(filter)
      return
    }
    setSectionSidebarFilterState(filter)
  },
  inspectSectionEdit(entry, options) {
    activeSessionController?.inspectSectionEdit(entry, options)
  },
  compare(action) {
    if (activeSessionController) {
      activeSessionController.compare(action)
      return
    }
    if (action.kind === 'exit') {
      exitCompareState()
    } else if (action.kind === 'show-whole-doc') {
      historySession.clearSectionScope()
    }
  },
  clearSectionScope() {
    if (activeSessionController) {
      activeSessionController.clearSectionScope()
      return
    }
    clearSectionScopeState()
  },
  toggleSectionSubheadings() {
    if (activeSessionController) {
      activeSessionController.toggleSectionSubheadings()
      return
    }
    toggleSectionSubheadingsState()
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

export function useHistorySession(): void {
  const { hocuspocusProvider, documentId, providerSyncing, providerStatus } = useStore(
    useShallow((s) => ({
      hocuspocusProvider: s.settings.hocuspocusProvider,
      documentId: s.settings.metadata?.documentId,
      providerSyncing: s.settings.editor.providerSyncing,
      providerStatus: s.settings.providerStatus
    }))
  )

  const {
    storeEditor,
    active,
    appliedVersion,
    pendingWatchVersion,
    pendingCompare,
    sectionScopeDocId,
    sectionScopeTocId
  } = useHistoryStore(
    useShallow((s) => ({
      storeEditor: s.editor,
      active: s.active,
      appliedVersion: s.appliedVersion,
      pendingWatchVersion: s.pendingWatchVersion,
      pendingCompare: s.pendingCompare,
      sectionScopeDocId: s.sectionScope.documentId,
      sectionScopeTocId: s.sectionScope.tocId
    }))
  )

  const { memberId, authLoading } = useAuthStore(
    useShallow((s) => ({
      memberId: s.profile?.id,
      authLoading: s.loading
    }))
  )
  const historyHash = useHistoryHash()

  // Namespaced fold key so snapshot hydration never prunes the live document's saved folds.
  const editor = useEditor(
    editorConfig({ editable: false, docName: `history:${documentId ?? 'pending'}` }),
    [documentId]
  )

  useEffect(() => {
    if (editor) useHistoryStore.setState({ editor, appliedVersion: null })
    return () => {
      if (useHistoryStore.getState().editor === editor) {
        useHistoryStore.setState({ editor: null, appliedVersion: null })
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
  }, [providerSyncing, providerStatus, hocuspocusProvider, documentId])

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
  }, [hocuspocusProvider, documentId])

  useEffect(() => {
    if (
      !active?.data ||
      !storeEditor ||
      pendingWatchVersion != null ||
      appliedVersion === active.version ||
      hasHistoryItemApplyFailed(active)
    ) {
      return
    }
    const result = applySnapshotToEditor({
      editor: storeEditor,
      item: active,
      logMessage: 'History: decode_failed when applying active (editor became ready)'
    })
    if (result === 'applied') {
      activeSessionController?.resolvePendingCompare()
    }
  }, [storeEditor, active, pendingWatchVersion, appliedVersion])

  // Clear the TOC / Heading-chat change indicator once History mounts for `(documentId, tocId)`
  // so aborted pre-navigation never drops the cue, while clicking Back immediately never
  // re-flashes `SectionChangeLine`.
  useEffect(() => {
    if (!documentId || !sectionScopeTocId) return
    if (sectionScopeDocId && sectionScopeDocId !== documentId) return
    sectionChanges.markViewed(sectionScopeTocId)
  }, [documentId, sectionScopeDocId, sectionScopeTocId])

  useEffect(() => {
    activeSessionController?.syncPendingCompare()
  }, [hocuspocusProvider, documentId, pendingCompare, historyHash, memberId, authLoading])

  useHistoryCompareDecorations()
}
