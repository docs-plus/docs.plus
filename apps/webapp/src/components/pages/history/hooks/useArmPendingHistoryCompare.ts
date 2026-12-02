import { getWorkspaceMemberLastLeft } from '@api'
import * as toast from '@components/toast'
import { useAuthStore, useStore } from '@stores'
import { useEffect, useRef } from 'react'

import { armCompareFromLastLeft } from '../armCompareFromLastLeft'
import { normalizeToPlainHistoryHash, useHistoryHash } from '../historyShareUrl'
import { HISTORY_LIST_GAP_MS, sendHistoryListRequest } from '../historyStatelessWire'
import { compareBaseSinceMessage, pickCompareBaseSince } from '../pickCompareBaseSince'
import { useEnterCompare } from './useHistoryCompare'
import { useVersionContent } from './useVersionContent'

/**
 * Consumes `#history?compare=since` and the unified `pendingCompare` slot once B (latest)
 * is loaded, then arms whole-document or section-scoped Compare.
 */
export function useArmPendingHistoryCompare(): void {
  const hocuspocusProvider = useStore((state) => state.settings.hocuspocusProvider)
  const documentId = useStore((state) => state.settings.metadata?.documentId)
  const pendingCompare = useStore((state) => state.pendingCompare)
  const historyList = useStore((state) => state.historyList)
  const historyAnchor = useStore((state) => state.historyAnchor)
  const activeHistory = useStore((state) => state.activeHistory)
  const loadingHistory = useStore((state) => state.loadingHistory)
  const pendingWatchVersion = useStore((state) => state.pendingWatchVersion)
  const pendingCompareVersion = useStore((state) => state.pendingCompareVersion)
  const compareMode = useStore((state) => state.compareMode)
  const compareBaseItem = useStore((state) => state.compareBaseItem)
  const compareSectionTocId = useStore((state) => state.compareSectionTocId)
  const historyHasMore = useStore((state) => state.historyHasMore)
  const silentListRefresh = useStore((state) => state.silentListRefresh)

  const memberId = useAuthStore((state) => state.profile?.id)
  const authLoading = useAuthStore((state) => state.loading)
  const historyHash = useHistoryHash()

  const sinceSendsRef = useRef<{ since: string; sends: number } | null>(null)
  const consumedHashKeyRef = useRef<string | null>(null)
  const promptedSignInHashRef = useRef<string | null>(null)
  const sectionLookupKeyRef = useRef<string | null>(null)
  const enterCompare = useEnterCompare()
  const { watchVersionContent } = useVersionContent()

  // Ingest `#history?compare=since` (and optional `&since=<iso>`) from email, push, or bell.
  useEffect(() => {
    if (!historyHash.isHistory || !historyHash.compareSince) {
      consumedHashKeyRef.current = null
      promptedSignInHashRef.current = null
      return
    }
    if (!documentId) return

    // If the link omits `since` and the reader is signed out, prompt inline sign-in
    // while keeping `#history?compare=since` so `next_hash` lands them back here.
    if (!historyHash.since && !memberId) {
      if (authLoading) return
      const hashStr = window.location.hash
      if (promptedSignInHashRef.current === hashStr) return
      promptedSignInHashRef.current = hashStr
      const returnTo = `${window.location.pathname}${window.location.search}${hashStr}`
      void import('@utils/openInlineSignInDialog').then((m) =>
        m.openInlineSignInDialog({ returnTo })
      )
      return
    }

    const key = `${documentId}:${historyHash.since ?? 'last-left'}:${memberId ?? 'anon'}`
    if (consumedHashKeyRef.current === key) return
    consumedHashKeyRef.current = key

    const store = useStore.getState()
    const existing = store.pendingCompare
    if (historyHash.since) {
      if (
        existing?.kind !== 'since' ||
        existing.documentId !== documentId ||
        existing.since !== historyHash.since
      ) {
        store.setPendingCompare({
          kind: 'since',
          documentId,
          since: historyHash.since,
          origin: 'url'
        })
      }
      normalizeToPlainHistoryHash()
      return
    }

    if (existing?.kind !== 'since' || existing.documentId !== documentId) {
      void armCompareFromLastLeft(documentId, memberId, { origin: 'url' })
    }
    normalizeToPlainHistoryHash()
  }, [
    historyHash.isHistory,
    historyHash.compareSince,
    historyHash.since,
    documentId,
    memberId,
    authLoading
  ])

  // Resolve missing `since` on a section compare intent (e.g. TOC "Show changes" before Last left loaded).
  useEffect(() => {
    const pendingSection = pendingCompare?.kind === 'section' ? pendingCompare : null
    if (!pendingSection) {
      sectionLookupKeyRef.current = null
      return
    }
    if (documentId && pendingSection.documentId !== documentId) {
      useStore.getState().clearPendingCompare()
      return
    }
    if (pendingSection.since != null) return
    if (!documentId) return
    if (!memberId) {
      if (!authLoading) useStore.getState().clearPendingCompare()
      return
    }

    const lookupKey = `${documentId}:${pendingSection.tocId}:${memberId}`
    if (sectionLookupKeyRef.current === lookupKey) return
    sectionLookupKeyRef.current = lookupKey

    let cancelled = false
    void getWorkspaceMemberLastLeft({ documentId, memberId }).then(({ data, error }) => {
      if (cancelled) return
      const store = useStore.getState()
      const current = store.pendingCompare
      if (
        current?.kind !== 'section' ||
        current.documentId !== documentId ||
        current.tocId !== pendingSection.tocId
      ) {
        return
      }
      if (error) {
        store.clearPendingCompare()
        toast.Error('Could not load the changes for this section.')
        return
      }
      const lastLeft = data?.last_connection_closed_at
      if (!lastLeft) {
        store.clearPendingCompare()
        toast.Info('No earlier visit to compare against.')
        return
      }
      store.setPendingCompare({ ...current, since: lastLeft })
    })

    return () => {
      cancelled = true
      sectionLookupKeyRef.current = null
    }
  }, [pendingCompare, documentId, memberId, authLoading])

  // Resolve Anchor and arm Compare from the single unified `pendingCompare` intent.
  useEffect(() => {
    if (documentId && pendingCompare && pendingCompare.documentId !== documentId) {
      useStore.getState().clearPendingCompare()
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
      sinceSendsRef.current = null
      return
    }
    if (!hocuspocusProvider) return
    // One silent flag covers one list at a time, so wait for any silent list to land.
    if (loadingHistory || silentListRefresh) return
    if (pendingWatchVersion != null || pendingCompareVersion != null) return
    if (!activeHistory || historyList.length === 0) return

    const head = historyList[0]
    if (!head) return

    // Last left can sit below the loaded pages. Ask once with `since` after the list gap,
    // and retry a refusal once. Arm from an echoed Anchor; never fall back to the oldest
    // loaded row while older pages exist. Count a send only when it leaves: a re-render
    // cancels the timer.
    const anchor = historyAnchor?.since === activeSince ? historyAnchor.item : null
    const sinceAt = Date.parse(activeSince)
    if (!Number.isFinite(sinceAt)) {
      useStore.getState().clearPendingCompare()
      return
    }
    if (
      !anchor &&
      historyHasMore &&
      !historyList.some((item) => Date.parse(item.createdAt) <= sinceAt)
    ) {
      const sent = sinceSendsRef.current
      const sends = sent?.since === activeSince ? sent.sends : 0
      if (sends >= 2) {
        useStore.getState().clearPendingCompare()
        if (activeSection) toast.Error('Could not load the changes for this section.')
        return
      }
      const timer = setTimeout(() => {
        sinceSendsRef.current = { since: activeSince, sends: sends + 1 }
        useStore.getState().setSilentListRefresh(true)
        sendHistoryListRequest(hocuspocusProvider, documentId, { since: activeSince })
      }, HISTORY_LIST_GAP_MS)
      return () => clearTimeout(timer)
    }

    const picked = pickCompareBaseSince(
      anchor ? [...historyList, anchor] : historyList,
      activeSince
    )
    if (picked.kind !== 'base') {
      const store = useStore.getState()
      if (activeSection?.returnToHeadingChat) {
        store.setReturnToHeadingChatTocId(activeSection.tocId)
      }
      store.clearPendingCompare()
      const message = compareBaseSinceMessage(picked)
      if (message) toast.Info(message)
      return
    }
    const base = picked.item

    if (activeHistory.version !== head.version) {
      normalizeToPlainHistoryHash()
      watchVersionContent(head.version, { updateUrl: false })
      return
    }

    const store = useStore.getState()
    const targetTocId = activeSection?.tocId ?? null
    if (
      compareMode &&
      compareBaseItem?.version === base.version &&
      compareSectionTocId === targetTocId
    ) {
      store.setCompareSince(activeSince)
      if (activeSection?.returnToHeadingChat) {
        store.setReturnToHeadingChatTocId(activeSection.tocId)
      }
      store.clearPendingCompare()
      normalizeToPlainHistoryHash()
      return
    }

    store.clearPendingCompare()
    normalizeToPlainHistoryHash()
    store.resetCompare()
    // A refusal here means the provider went away, not that the document stood
    // still, and neither frozen message states that. Say nothing.
    enterCompare(base.version, {
      since: activeSince,
      sectionTocId: targetTocId,
      returnToHeadingChatTocId: activeSection?.returnToHeadingChat ? activeSection.tocId : null
    })
  }, [
    pendingCompare,
    hocuspocusProvider,
    documentId,
    loadingHistory,
    pendingWatchVersion,
    pendingCompareVersion,
    activeHistory,
    historyList,
    historyAnchor,
    compareMode,
    compareBaseItem,
    compareSectionTocId,
    historyHasMore,
    silentListRefresh,
    watchVersionContent,
    enterCompare
  ])
}
