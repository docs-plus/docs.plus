import * as toast from '@components/toast'
import { useHistoryStore } from '@stores'
import type { HistoryItem, VersionFailureReason } from '@types'

import {
  readEffectiveHistoryVersion,
  replaceHistoryHashVersion,
  resolveHistoryListTargetVersion
} from '../historyShareUrl'
import { HISTORY_LIST_GAP_MS } from '../historyStatelessWire'

const DEEP_LINK_PAGE_CAP = 40

export interface HistoryDeepLinkWalker {
  isWalking(list: readonly HistoryItem[]): boolean
  cancel(): void
  openListTarget(list: readonly HistoryItem[]): void
  onOlderPageArrived(list: readonly HistoryItem[]): void
  onListFailure(list: readonly HistoryItem[], reason: VersionFailureReason | undefined): boolean
}

/**
 * Walks older `history.list` pages at the server cooldown pace until a deep-linked
 * `?version=<n>` lands in memory, retrying a single rate-limited refusal before falling back.
 */
export function createHistoryDeepLinkWalker(deps: {
  isDisposed: () => boolean
  getLocationHash: () => string
  getLocationSearch: () => string
  loadOlder: () => void
  watch: (version: number, options?: { updateUrl?: boolean }) => void
}): HistoryDeepLinkWalker {
  let deepLinkPages = 0
  let deepLinkRetried = false
  let walkTimer: ReturnType<typeof setTimeout> | null = null

  const clearWalkTimer = (): void => {
    if (walkTimer != null) {
      clearTimeout(walkTimer)
      walkTimer = null
    }
  }

  const cancel = (): void => {
    clearWalkTimer()
    deepLinkPages = 0
    deepLinkRetried = false
  }

  const deepLinkBelowLoaded = (list: readonly HistoryItem[]): boolean => {
    const version = readEffectiveHistoryVersion(deps.getLocationHash(), deps.getLocationSearch())
    const { hasMore, nextBefore } = useHistoryStore.getState().pagination
    return (
      version != null &&
      nextBefore != null &&
      hasMore &&
      version < nextBefore &&
      !list.some((item) => item.version === version)
    )
  }

  const isWalking = (list: readonly HistoryItem[]): boolean => {
    const s = useHistoryStore.getState()
    return s.loading && s.pendingWatchVersion == null && deepLinkBelowLoaded(list)
  }

  const pageTowardDeepLink = (): void => {
    clearWalkTimer()
    walkTimer = setTimeout(() => {
      walkTimer = null
      if (!deps.isDisposed() && isWalking(useHistoryStore.getState().list)) {
        deps.loadOlder()
      }
    }, HISTORY_LIST_GAP_MS)
  }

  const openResolvedTarget = (list: readonly HistoryItem[]): void => {
    const resolved = resolveHistoryListTargetVersion(
      list,
      deps.getLocationHash(),
      deps.getLocationSearch()
    )
    if (resolved == null) {
      useHistoryStore.setState({ pendingWatchVersion: null, loading: false })
      return
    }

    const { targetVersion, invalidDeepLink } = resolved
    if (invalidDeepLink) {
      toast.Error("That version isn't available anymore")
      replaceHistoryHashVersion(targetVersion)
    }

    const syncUrlOnWatch =
      invalidDeepLink ||
      readEffectiveHistoryVersion(deps.getLocationHash(), deps.getLocationSearch()) != null
    deps.watch(targetVersion, { updateUrl: syncUrlOnWatch })
  }

  const openListTarget = (list: readonly HistoryItem[]): void => {
    if (deepLinkPages < DEEP_LINK_PAGE_CAP && deepLinkBelowLoaded(list)) {
      deepLinkPages += 1
      pageTowardDeepLink()
      return
    }
    openResolvedTarget(list)
  }

  const onOlderPageArrived = (list: readonly HistoryItem[]): void => {
    deepLinkRetried = false
    openListTarget(list)
  }

  const onListFailure = (
    list: readonly HistoryItem[],
    reason: VersionFailureReason | undefined
  ): boolean => {
    if (!isWalking(list)) return false
    if (reason === 'rate-limited' && !deepLinkRetried) {
      deepLinkRetried = true
      pageTowardDeepLink()
    } else {
      openResolvedTarget(list)
    }
    return true
  }

  return {
    isWalking,
    cancel,
    openListTarget,
    onOlderPageArrived,
    onListFailure
  }
}
