import { openHeadingChatBrowse } from '@services/openHeadingChatroom'
import { useStore } from '@stores'

import { bindHistoryDecodeCache, clearHistoryDecodeCache } from './historyDecodeCache'
import { clearHistoryHash, parseHistoryHash } from './historyShareUrl'
import { cancelDeepLinkWalk } from './statelessMessageHandlers'

export function resetHistorySessionForMount(): void {
  const state = useStore.getState()
  const documentId = state.settings.metadata?.documentId
  cancelDeepLinkWalk()
  // Keeps cached decoded versions when remounting History on the same documentId;
  // wipes on document switch. Full cache clear happens on History unmount below.
  bindHistoryDecodeCache(documentId)
  // Pending compare intents survive mount for the same document, and drop on mismatch.
  if (documentId && state.pendingCompare && state.pendingCompare.documentId !== documentId) {
    state.clearPendingCompare()
  }
  state.setActiveHistory(null)
  state.setPendingWatchVersion(null)
  state.setHistoryList([])
  state.setProfiles({})
  state.setClientAuthors([])
  state.setHistoryAnchor(null)
  state.setSilentListRefresh(false)
  state.setHistoryHasMore(false)
  state.setHistoryNextBefore(null)
  state.setPendingOlderBefore(null)
  state.resetCompare()
  state.setReturnToHeadingChatTocId(null)
  state.setLoadingHistory(true)
}

export function clearHistorySession(): void {
  resetHistorySessionForMount()
  const state = useStore.getState()
  state.setEditor(null)
  // Clear unconsumed compare intents when genuinely leaving `#history` (e.g. browser Back),
  // while preserving them across React StrictMode double-mount inside `#history`.
  if (typeof window !== 'undefined' && !parseHistoryHash(window.location.hash).isHistory) {
    state.clearPendingCompare()
  }
  clearHistoryDecodeCache()
}

/** Explicit History exit ("Back to document"): clears pending intents and restores desktop Heading chat focus when requested. */
export function exitHistoryView(): void {
  const state = useStore.getState()
  const returnTocId = state.returnToHeadingChatTocId
  const isMobile = state.settings.editor.isMobile

  state.clearPendingCompare()
  state.setReturnToHeadingChatTocId(null)

  if (!isMobile && returnTocId) {
    openHeadingChatBrowse({ headingId: returnTocId, focusEditor: true })
  }
  clearHistoryHash()
}
