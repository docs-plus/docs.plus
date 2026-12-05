import * as toast from '@components/toast'
import { sectionChanges } from '@services/sectionChanges'
import { armCompareSince, useAuthStore, useHistoryStore } from '@stores'
import { useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { normalizeToPlainHistoryHash, useHistoryHash } from '../historyShareUrl'
import type { InternalHistorySessionController } from '../session/controller'

/**
 * Thin React bridge that consumes `#history?compare=since`, fills missing `since` on
 * section-compare intents via single-flight `sectionChanges.resolveLastLeft`, and
 * triggers controller-owned pending-compare resolution whenever session state settles.
 */
export function useHistoryPendingCompare(params: {
  documentId: string | undefined
  providerKey: unknown
  getController: () => InternalHistorySessionController | null
}): void {
  const { documentId, providerKey, getController } = params
  const memberId = useAuthStore((s) => s.profile?.id)
  const authLoading = useAuthStore((s) => s.loading)
  const historyHash = useHistoryHash()

  const {
    pendingCompare,
    loading,
    silentListRefresh,
    pendingWatchVersion,
    comparePendingBaseVersion,
    active,
    list,
    anchor,
    compareActive,
    compareBaseItem,
    compareSectionTocId,
    hasMore
  } = useHistoryStore(
    useShallow((s) => ({
      pendingCompare: s.pendingCompare,
      loading: s.loading,
      silentListRefresh: s.silentListRefresh,
      pendingWatchVersion: s.pendingWatchVersion,
      comparePendingBaseVersion: s.compare.pendingBaseVersion,
      active: s.active,
      list: s.list,
      anchor: s.anchor,
      compareActive: s.compare.active,
      compareBaseItem: s.compare.baseItem,
      compareSectionTocId: s.compare.sectionTocId,
      hasMore: s.pagination.hasMore
    }))
  )

  const consumedHashKeyRef = useRef<string | null>(null)
  const promptedSignInHashRef = useRef<string | null>(null)
  const sectionLookupKeyRef = useRef<string | null>(null)

  // 1. Consume `#history?compare=since` deep links into unified `pendingCompare`.
  useEffect(() => {
    if (!historyHash.isHistory || !historyHash.compareSince) {
      consumedHashKeyRef.current = null
      promptedSignInHashRef.current = null
      return
    }
    if (!documentId) return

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

    const existing = useHistoryStore.getState().pendingCompare
    if (historyHash.since) {
      if (
        existing?.kind !== 'since' ||
        existing.documentId !== documentId ||
        existing.since !== historyHash.since
      ) {
        useHistoryStore.setState({
          pendingCompare: {
            kind: 'since',
            documentId,
            since: historyHash.since,
            origin: 'url'
          }
        })
      }
      normalizeToPlainHistoryHash()
      return
    }

    if (existing?.kind !== 'since' || existing.documentId !== documentId) {
      void armCompareSince({ documentId, memberId, origin: 'url' })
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

  // 2. Fill missing `since` on a section compare intent via single-flight `resolveLastLeft`.
  useEffect(() => {
    const pendingSection = pendingCompare?.kind === 'section' ? pendingCompare : null
    if (!pendingSection) {
      sectionLookupKeyRef.current = null
      return
    }
    if (documentId && pendingSection.documentId !== documentId) {
      useHistoryStore.setState({ pendingCompare: null })
      return
    }
    if (pendingSection.since != null || !documentId) return
    if (!memberId) {
      if (!authLoading) useHistoryStore.setState({ pendingCompare: null })
      return
    }

    const lookupKey = `${documentId}:${pendingSection.tocId}:${memberId}`
    if (sectionLookupKeyRef.current === lookupKey) return
    sectionLookupKeyRef.current = lookupKey

    let cancelled = false
    void sectionChanges.resolveLastLeft(documentId, memberId).then(({ lastLeft, error }) => {
      if (cancelled) return
      const current = useHistoryStore.getState().pendingCompare
      if (
        current?.kind !== 'section' ||
        current.documentId !== documentId ||
        current.tocId !== pendingSection.tocId
      ) {
        return
      }
      if (error) {
        useHistoryStore.setState({ pendingCompare: null })
        toast.Error('Could not load the changes for this section.')
        return
      }
      if (!lastLeft) {
        useHistoryStore.setState({ pendingCompare: null })
        toast.Info('No earlier visit to compare against.')
        return
      }
      useHistoryStore.setState({ pendingCompare: { ...current, since: lastLeft } })
    })

    return () => {
      cancelled = true
      sectionLookupKeyRef.current = null
    }
  }, [pendingCompare, documentId, memberId, authLoading])

  // 3. Drive controller-owned anchor retry & atomic compare entry whenever state settles.
  useEffect(() => {
    getController()?.resolvePendingCompare()
  }, [
    getController,
    providerKey,
    documentId,
    pendingCompare,
    loading,
    silentListRefresh,
    pendingWatchVersion,
    comparePendingBaseVersion,
    active,
    list,
    anchor,
    compareActive,
    compareBaseItem,
    compareSectionTocId,
    hasMore
  ])
}
