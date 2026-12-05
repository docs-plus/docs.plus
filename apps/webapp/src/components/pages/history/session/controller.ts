import * as toast from '@components/toast'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { headingChat } from '@services/headingChat'
import { INITIAL_HISTORY_COMPARE, useHistoryStore, useStore } from '@stores'
import type { HistoryItem, ProviderStatus } from '@types'
import { isProviderDisconnected } from '@utils/providerCollabStatus'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'

import { type DecodedHistoryVersion, decodeHistorySnapshot } from '../historyDecodeCache'
import {
  clearHistoryHash,
  parseHistoryHash,
  replaceHistoryHashVersion,
  resolveHistoryListTargetVersion
} from '../historyShareUrl'
import {
  HISTORY_LIST_GAP_MS,
  sendHistoryListRequest,
  sendHistoryRevertRequest,
  sendHistoryWatchRequest
} from '../historyStatelessWire'
import { createPendingCompareResolver, type EnterCompareOptions } from './pendingCompareResolver'
import { createHistoryWireHandlers } from './wireHandlers'

export type HistoryCompareAction =
  | { kind: 'toggle' }
  | { kind: 'pick-base'; version: number }
  | { kind: 'show-whole-doc' }
  | { kind: 'step'; delta: 1 | -1 }
  | { kind: 'exit' }

export interface HistorySessionController {
  watch(version: number, options?: { updateUrl?: boolean }): void
  loadOlder(): void
  compare(action: HistoryCompareAction): void
  /** Owns `restoring: true` + 30s timeout + disconnect/watch guards directly. */
  restore(): void
  /** Clears `pendingCompare` + `returnToHeadingChatTocId`, returns desktop Heading chat when requested, clears `#history`. */
  exit(): void
  /** Single-pass Yjs decode (`doc` + `clientIds` + `blockTypes` in 1 `Y.Doc` lifecycle), strict 16 MB LRU cap. */
  decode(version: number, data: string | undefined): DecodedHistoryVersion | null
}

export type InternalEnterCompareOptions = EnterCompareOptions

export type InternalHistorySessionController = HistorySessionController & {
  fetchList(): void
  enterCompare(version: number, options?: InternalEnterCompareOptions): boolean
  resolvePendingCompare(): void
  dispose(): void
}

const DEEP_LINK_PAGE_CAP = 40
const SILENT_REFRESH_DEBOUNCE_MS = 2000
/** Matches the server's own version-op budget. */
export const HISTORY_RESTORE_TIMEOUT_MS = 30_000

function getLocationHash(): string {
  return typeof window !== 'undefined' ? window.location.hash : ''
}

/** Shared exit routine for both the active controller and the unmounted proxy fallback. */
export function exitHistoryView(
  getIsMobile: () => boolean = () => Boolean(useStore.getState().settings.editor.isMobile)
): void {
  const returnTocId = useHistoryStore.getState().returnToHeadingChatTocId
  useHistoryStore.setState({ pendingCompare: null, returnToHeadingChatTocId: null })
  if (!getIsMobile() && returnTocId) {
    headingChat.open({ kind: 'heading', headingId: returnTocId, focusComposer: true })
  }
  clearHistoryHash()
}

export function createHistorySessionController(deps: {
  statelessPort: ProviderStatelessPort
  getDocumentId?: () => string | undefined
  getProviderStatus?: () => ProviderStatus
  getIsMobile?: () => boolean
}): InternalHistorySessionController {
  const {
    statelessPort,
    getDocumentId = () => useStore.getState().settings.metadata?.documentId,
    getProviderStatus = () => useStore.getState().settings.providerStatus,
    getIsMobile = () => Boolean(useStore.getState().settings.editor.isMobile)
  } = deps

  let disposed = false
  let sawDisconnect = getProviderStatus() === 'offline'
  let deepLinkPages = 0
  let deepLinkRetried = false
  let walkTimer: ReturnType<typeof setTimeout> | null = null
  let silentRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let restoreTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null): null => {
    if (timer != null) clearTimeout(timer)
    return null
  }

  const cancelDeepLinkWalk = (): void => {
    walkTimer = clearTimer(walkTimer)
    deepLinkPages = 0
    deepLinkRetried = false
  }

  const clearAllTimers = (): void => {
    cancelDeepLinkWalk()
    silentRefreshTimer = clearTimer(silentRefreshTimer)
    restoreTimer = clearTimer(restoreTimer)
    pendingCompareResolver.cancel()
  }

  const deepLinkBelowLoaded = (list: readonly HistoryItem[]): boolean => {
    const version = parseHistoryHash(getLocationHash()).version
    const { hasMore, nextBefore } = useHistoryStore.getState().pagination
    return (
      version != null &&
      nextBefore != null &&
      hasMore &&
      version < nextBefore &&
      !list.some((item) => item.version === version)
    )
  }

  const isDeepLinkWalk = (list: readonly HistoryItem[]): boolean => {
    const s = useHistoryStore.getState()
    return s.loading && s.pendingWatchVersion == null && deepLinkBelowLoaded(list)
  }

  const loadOlder = (): void => {
    if (disposed) return
    const { pagination } = useHistoryStore.getState()
    if (pagination.nextBefore == null || pagination.pendingOlderBefore != null) return
    const beforeVersion = pagination.nextBefore
    useHistoryStore.setState((s) => ({
      pagination: { ...s.pagination, pendingOlderBefore: beforeVersion }
    }))
    sendHistoryListRequest(statelessPort, getDocumentId(), { beforeVersion })
  }

  const pageTowardDeepLink = (): void => {
    walkTimer = clearTimer(walkTimer)
    walkTimer = setTimeout(() => {
      walkTimer = null
      if (!disposed && isDeepLinkWalk(useHistoryStore.getState().list)) loadOlder()
    }, HISTORY_LIST_GAP_MS)
  }

  const watch = (version: number, options: { updateUrl?: boolean } = {}): void => {
    if (disposed) return
    cancelDeepLinkWalk()
    const { updateUrl = true } = options
    useHistoryStore.setState((s) => {
      const sameAsCompareA =
        s.compare.active &&
        (s.compare.baseItem?.version === version || s.compare.pendingBaseVersion === version)
      return {
        pendingWatchVersion: version,
        loading: true,
        ...(sameAsCompareA ? { compare: INITIAL_HISTORY_COMPARE } : {})
      }
    })
    if (updateUrl) replaceHistoryHashVersion(version)
    sendHistoryWatchRequest(statelessPort, version, getDocumentId())
  }

  const enterCompare = (version: number, options?: InternalEnterCompareOptions): boolean => {
    if (disposed) return false
    if (useHistoryStore.getState().active?.version === version) return false
    useHistoryStore.setState((s) => {
      const base = options?.resetCompare ? INITIAL_HISTORY_COMPARE : s.compare
      return {
        compare: {
          ...base,
          active: true,
          since: options?.keepSince ? (options.since ?? base.since) : (options?.since ?? null),
          sectionTocId:
            options?.sectionTocId !== undefined ? options.sectionTocId : base.sectionTocId,
          pendingBaseVersion: version
        },
        ...(options?.clearPendingCompare ? { pendingCompare: null } : {}),
        ...(options?.returnToHeadingChatTocId !== undefined
          ? { returnToHeadingChatTocId: options.returnToHeadingChatTocId }
          : {})
      }
    })
    sendHistoryWatchRequest(statelessPort, version, getDocumentId())
    return true
  }

  const compare = (action: HistoryCompareAction): void => {
    if (disposed) return
    const state = useHistoryStore.getState()
    switch (action.kind) {
      case 'toggle': {
        if (state.compare.active) {
          useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
          return
        }
        const activeIndex = state.active
          ? state.list.findIndex((item) => item.version === state.active?.version)
          : -1
        const previousEntry = activeIndex >= 0 ? state.list[activeIndex + 1] : undefined
        if (previousEntry) enterCompare(previousEntry.version, { since: null, sectionTocId: null })
        return
      }
      case 'pick-base':
        enterCompare(action.version, { since: null })
        return
      case 'show-whole-doc':
        useHistoryStore.setState((s) => ({ compare: { ...s.compare, sectionTocId: null } }))
        return
      case 'step': {
        const total = state.compare.steps.length
        if (total <= 1) return
        const current = Math.max(0, Math.min(state.compare.activeStepIndex, total - 1))
        const next = (current + action.delta + total) % total
        useHistoryStore.setState((s) => ({ compare: { ...s.compare, activeStepIndex: next } }))
        announcePolite(`Change ${next + 1} of ${total}`)
        return
      }
      case 'exit':
        useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
        return
      default: {
        const _exhaustive: never = action
        return _exhaustive
      }
    }
  }

  const restore = (): void => {
    if (disposed) return
    const state = useHistoryStore.getState()
    if (!state.active?.version || state.pendingWatchVersion != null || state.restoring) return

    if (isProviderDisconnected(getProviderStatus())) {
      toast.Error('You are not connected to this document. Reconnect, then try again.')
      return
    }

    useHistoryStore.setState({ restoring: true, loading: true })
    sendHistoryRevertRequest(statelessPort, state.active.version, getDocumentId())

    restoreTimer = clearTimer(restoreTimer)
    restoreTimer = setTimeout(() => {
      restoreTimer = null
      if (disposed) return
      useHistoryStore.setState({ restoring: false, loading: false })
      toast.Error(
        'We did not get an answer from the server. The restore may still have run. Go back to the document and check the text.'
      )
    }, HISTORY_RESTORE_TIMEOUT_MS)
  }

  const exit = (): void => {
    clearAllTimers()
    exitHistoryView(getIsMobile)
  }

  const fetchList = (): void => {
    if (disposed) return
    const documentId = getDocumentId()
    const state = useHistoryStore.getState()
    useHistoryStore.setState({ silentListRefresh: false, loading: true })

    const pendingSince =
      state.pendingCompare && state.pendingCompare.documentId === documentId
        ? state.pendingCompare.since
        : parseHistoryHash(getLocationHash()).since

    sendHistoryListRequest(statelessPort, documentId, { since: pendingSince })
  }

  const requestSilentListRefresh = (): void => {
    if (disposed) return
    silentRefreshTimer = clearTimer(silentRefreshTimer)
    silentRefreshTimer = setTimeout(() => {
      silentRefreshTimer = null
      if (disposed) return
      const s = useHistoryStore.getState()
      if (
        s.silentListRefresh ||
        s.loading ||
        s.pendingWatchVersion != null ||
        s.compare.pendingBaseVersion != null
      ) {
        return
      }
      useHistoryStore.setState({ silentListRefresh: true })
      sendHistoryListRequest(statelessPort, getDocumentId())
    }, SILENT_REFRESH_DEBOUNCE_MS)
  }

  const openResolvedTarget = (list: readonly HistoryItem[]): void => {
    const resolved = resolveHistoryListTargetVersion(list, getLocationHash())
    if (resolved == null) {
      useHistoryStore.setState({ pendingWatchVersion: null, loading: false })
      return
    }

    const { targetVersion, invalidDeepLink } = resolved
    if (invalidDeepLink) {
      toast.Error("That version isn't available anymore")
      replaceHistoryHashVersion(targetVersion)
    }

    const syncUrlOnWatch = invalidDeepLink || parseHistoryHash(getLocationHash()).version != null
    watch(targetVersion, { updateUrl: syncUrlOnWatch })
  }

  const openListTarget = (list: readonly HistoryItem[]): void => {
    if (deepLinkPages < DEEP_LINK_PAGE_CAP && deepLinkBelowLoaded(list)) {
      deepLinkPages += 1
      pageTowardDeepLink()
      return
    }
    openResolvedTarget(list)
  }

  const pendingCompareResolver = createPendingCompareResolver({
    statelessPort,
    isDisposed: () => disposed,
    getDocumentId,
    watch,
    enterCompare
  })

  const { handleMessage } = createHistoryWireHandlers({
    isDisposed: () => disposed,
    getDocumentId,
    getLocationHash,
    isDeepLinkWalk,
    hasDeepLinkRetried: () => deepLinkRetried,
    setDeepLinkRetried: (retried) => {
      deepLinkRetried = retried
    },
    cancelDeepLinkWalk,
    pageTowardDeepLink,
    clearRestoreTimer: () => {
      restoreTimer = clearTimer(restoreTimer)
    },
    requestSilentListRefresh,
    watch,
    openListTarget,
    openResolvedTarget
  })

  const unsubMessage = statelessPort.onMessage(handleMessage)
  const unsubLifecycle = statelessPort.onLifecycle({
    onDisconnect: () => {
      if (disposed) return
      sawDisconnect = true
      useHistoryStore.setState((s) => ({
        pendingWatchVersion: null,
        silentListRefresh: false,
        compare: { ...s.compare, pendingBaseVersion: null },
        pagination: { ...s.pagination, pendingOlderBefore: null }
      }))
    },
    onConnect: () => {
      if (disposed) return
      const s = useHistoryStore.getState()
      if (!sawDisconnect && s.list.length > 0) return
      sawDisconnect = false
      if (s.list.length === 0 || s.loading) fetchList()
    }
  })

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearAllTimers()
    unsubMessage()
    unsubLifecycle()
  }

  return {
    watch,
    loadOlder,
    compare,
    restore,
    exit,
    decode: decodeHistorySnapshot,
    fetchList,
    enterCompare,
    resolvePendingCompare: pendingCompareResolver.resolve,
    dispose
  }
}
