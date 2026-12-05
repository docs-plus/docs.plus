import * as toast from '@components/toast'
import { useHistoryStore } from '@stores'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'

import { normalizeToPlainHistoryHash } from '../historyShareUrl'
import { HISTORY_LIST_GAP_MS, sendHistoryListRequest } from '../historyStatelessWire'
import { compareBaseSinceMessage, pickCompareBaseSince } from '../pickCompareBaseSince'

export type EnterCompareOptions = {
  since?: string | null
  sectionTocId?: string | null
  returnToHeadingChatTocId?: string | null
  keepSince?: boolean
  resetCompare?: boolean
  clearPendingCompare?: boolean
}

/**
 * Controller-owned pending-compare resolver and `since` anchor retry loop.
 * Absorbs anchor retries out of React so controller tests exercise it directly.
 */
export function createPendingCompareResolver(deps: {
  statelessPort: ProviderStatelessPort
  isDisposed: () => boolean
  getDocumentId: () => string | undefined
  watch: (version: number, options?: { updateUrl?: boolean }) => void
  enterCompare: (version: number, options?: EnterCompareOptions) => boolean
}) {
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let sinceSends: { since: string; sends: number } | null = null

  const clearTimer = (): void => {
    if (retryTimer != null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const reset = (): void => {
    clearTimer()
    sinceSends = null
  }

  const resolve = (): void => {
    if (deps.isDisposed()) return
    const documentId = deps.getDocumentId()
    const state = useHistoryStore.getState()
    const { pendingCompare } = state

    if (documentId && pendingCompare && pendingCompare.documentId !== documentId) {
      reset()
      useHistoryStore.setState({ pendingCompare: null })
      return
    }

    const activePending =
      pendingCompare &&
      pendingCompare.since != null &&
      (!documentId || pendingCompare.documentId === documentId)
        ? pendingCompare
        : null
    const activeSince = activePending?.since ?? null
    const activeSection = activePending?.kind === 'section' ? activePending : null

    if (!activeSince) {
      reset()
      return
    }
    if (sinceSends && sinceSends.since !== activeSince) {
      reset()
    }
    if (state.loading || state.silentListRefresh) return
    if (state.pendingWatchVersion != null || state.compare.pendingBaseVersion != null) return
    const head = state.list[0]
    if (!state.active || !head) return

    const sinceAt = Date.parse(activeSince)
    if (!Number.isFinite(sinceAt)) {
      clearTimer()
      useHistoryStore.setState({ pendingCompare: null })
      return
    }

    const matchedAnchor = state.anchor?.since === activeSince ? state.anchor.item : null
    if (
      !matchedAnchor &&
      state.pagination.hasMore &&
      !state.list.some((item) => Date.parse(item.createdAt) <= sinceAt)
    ) {
      const sends = sinceSends?.since === activeSince ? sinceSends.sends : 0
      if (sends >= 2) {
        clearTimer()
        useHistoryStore.setState({ pendingCompare: null })
        if (activeSection) toast.Error('Could not load the changes for this section.')
        return
      }
      if (retryTimer == null) {
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (deps.isDisposed()) return
          sinceSends = { since: activeSince, sends: sends + 1 }
          useHistoryStore.setState({ silentListRefresh: true })
          sendHistoryListRequest(deps.statelessPort, deps.getDocumentId(), { since: activeSince })
        }, HISTORY_LIST_GAP_MS)
      }
      return
    }

    clearTimer()
    const picked = pickCompareBaseSince(
      matchedAnchor ? [...state.list, matchedAnchor] : state.list,
      activeSince
    )
    if (picked.kind !== 'base') {
      useHistoryStore.setState((s) => ({
        pendingCompare: null,
        returnToHeadingChatTocId: activeSection?.returnToHeadingChat
          ? activeSection.tocId
          : s.returnToHeadingChatTocId
      }))
      const message = compareBaseSinceMessage(picked)
      if (message) toast.Info(message)
      return
    }

    if (state.active.version !== head.version) {
      normalizeToPlainHistoryHash()
      deps.watch(head.version, { updateUrl: false })
      return
    }

    const targetTocId = activeSection?.tocId ?? null
    if (
      state.compare.active &&
      state.compare.baseItem?.version === picked.item.version &&
      state.compare.sectionTocId === targetTocId
    ) {
      useHistoryStore.setState((s) => ({
        pendingCompare: null,
        compare: { ...s.compare, since: activeSince },
        returnToHeadingChatTocId: activeSection?.returnToHeadingChat
          ? activeSection.tocId
          : s.returnToHeadingChatTocId
      }))
      normalizeToPlainHistoryHash()
      return
    }

    normalizeToPlainHistoryHash()
    deps.enterCompare(picked.item.version, {
      resetCompare: true,
      clearPendingCompare: true,
      since: activeSince,
      keepSince: true,
      sectionTocId: targetTocId,
      returnToHeadingChatTocId: activeSection?.returnToHeadingChat ? activeSection.tocId : null
    })
  }

  return { resolve, cancel: clearTimer }
}
