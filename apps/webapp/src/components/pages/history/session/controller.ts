import * as toast from '@components/toast'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { headingChat } from '@services/headingChat'
import {
  cancelPendingCompareArm,
  exitCompareState,
  type HistoryCompareState,
  type HistorySessionState,
  INITIAL_HISTORY_COMPARE,
  INITIAL_HISTORY_SECTION_SCOPE,
  toggleSectionSubheadingsState,
  useAuthStore,
  useHistoryStore,
  useStore
} from '@stores'
import type { HistoryItem, ProviderStatus } from '@types'
import { isProviderDisconnected } from '@utils/providerCollabStatus'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'

import { resolveCompareToggleTarget, resolveVersionMetadata } from '../helpers'
import {
  type DecodedHistoryVersion,
  decodeHistorySnapshot,
  evictHistoryDecodeCacheEntry,
  getCachedHistoryWatchItem
} from '../historyDecodeCache'
import {
  clearHistoryHash,
  readEffectiveHistoryVersion,
  replaceHistoryHashSection,
  replaceHistoryHashVersion,
  replaceHistoryHashVersionAsync
} from '../historyShareUrl'
import {
  sendHistoryListRequest,
  sendHistoryRevertRequest,
  sendHistoryWatchRequest
} from '../historyStatelessWire'
import type { HistoryCompareAction, SectionTimelineEntry } from '../types'
import { createHistoryDeepLinkWalker } from './deepLinkWalker'
import { createPendingCompareResolver, type EnterCompareOptions } from './pendingCompareResolver'
import { createSectionTimeline } from './sectionTimeline'
import { applyDecodedToEditor } from './snapshotApply'
import { createHistoryWireHandlers } from './wireHandlers'

export interface HistorySessionController {
  watch(version: number, options?: { updateUrl?: boolean; awaitDismiss?: boolean }): void
  loadOlder(): void
  loadOlderSectionEdits(): void
  setSectionSidebarFilter(filter: 'section' | 'all'): void
  inspectSectionEdit(entry: SectionTimelineEntry, options?: { awaitDismiss?: boolean }): void
  compare(action: HistoryCompareAction): void
  /** Clears section scope and strips `section=` from the hash without exiting compare. */
  clearSectionScope(): void
  /** Toggles section sub-headings inclusion and records the explicit user choice. */
  toggleSectionSubheadings(): void
  /** Owns `restoring: true` + 30s timeout + disconnect/watch guards directly. */
  restore(): void
  /** Clears `pendingCompare` + `returnToHeadingChat`, returns desktop Heading chat or stores `pendingReturnToc`, clears `#history`. */
  exit(): void
  /** Single-pass Yjs decode (`doc` + `clientIds` + `blockTypes` in 1 `Y.Doc` lifecycle), strict 16 MB LRU cap. */
  decode(version: number, data: string | undefined): DecodedHistoryVersion | null
}

export type InternalHistorySessionController = HistorySessionController & {
  fetchList(): void
  enterCompare(version: number, options?: EnterCompareOptions): boolean
  resolvePendingCompare(): void
  syncPendingCompare(): void
  dispose(): void
}

const SILENT_REFRESH_DEBOUNCE_MS = 2000
/** Matches the server's own version-op budget. */
const HISTORY_RESTORE_TIMEOUT_MS = 30_000

function getLocationHash(): string {
  return typeof window !== 'undefined' ? window.location.hash : ''
}

function getLocationSearch(): string {
  return typeof window !== 'undefined' ? window.location.search : ''
}

function mergeCachedWatchWithMetadata(
  list: readonly HistoryItem[],
  timelineEntries: readonly SectionTimelineEntry[],
  cached: HistoryItem
): HistoryItem {
  const resolved = resolveVersionMetadata(cached, list, timelineEntries) ?? cached
  return resolved === cached ? cached : { ...cached, ...resolved, data: cached.data }
}

function resolveValidCachedBase(version: number): HistoryItem | null {
  const cached = getCachedHistoryWatchItem(version)
  if (!cached?.data) return null
  if (!decodeHistorySnapshot(cached.version, cached.data)) {
    evictHistoryDecodeCacheEntry(version)
    return null
  }
  return cached
}

function buildCompareState(
  base: HistoryCompareState,
  version: number,
  cachedBase: HistoryItem | null,
  state: HistorySessionState,
  since: string | null
): HistoryCompareState {
  const mergedBase = cachedBase
    ? mergeCachedWatchWithMetadata(state.list, state.sectionScope.timelineEntries, cachedBase)
    : null
  return {
    ...base,
    active: true,
    since,
    ...(mergedBase
      ? { baseItem: mergedBase, pendingBaseVersion: null }
      : { pendingBaseVersion: version })
  }
}

function resolveNextSectionScope(
  current: HistorySessionState['sectionScope'],
  target: EnterCompareOptions['sectionTarget'],
  patch: EnterCompareOptions['sectionScopePatch']
): HistorySessionState['sectionScope'] {
  let next = current
  if (target === null) {
    next = INITIAL_HISTORY_SECTION_SCOPE
  } else if (target !== undefined) {
    const sameTarget =
      current.tocId === target.tocId &&
      (!current.documentId || current.documentId === target.documentId)
    next = sameTarget
      ? { ...current, documentId: target.documentId }
      : { ...INITIAL_HISTORY_SECTION_SCOPE, documentId: target.documentId, tocId: target.tocId }
  }
  return patch ? { ...next, ...patch } : next
}

/** Shared section-scope clear routine for both the active controller and the unmounted proxy fallback. */
export function clearSectionScopeState(): void {
  useHistoryStore.setState((s) => ({
    sectionScope: INITIAL_HISTORY_SECTION_SCOPE,
    ...(s.pendingCompare?.kind === 'section' ? { pendingCompare: null } : {})
  }))
  replaceHistoryHashSection(null)
}

/** Shared exit routine for both the active controller and the unmounted proxy fallback. */
export function exitHistoryView(
  getIsMobile: () => boolean = () => Boolean(useStore.getState().settings.editor.isMobile),
  getDocumentId: () => string | undefined = () => useStore.getState().settings.metadata?.documentId
): void {
  cancelPendingCompareArm()
  const currentDocumentId = getDocumentId()
  const { returnToHeadingChat, sectionScope } = useHistoryStore.getState()
  const returnTarget =
    returnToHeadingChat &&
    (!currentDocumentId || returnToHeadingChat.documentId === currentDocumentId)
      ? returnToHeadingChat
      : null
  const reopenHeadingChat = !getIsMobile() && Boolean(returnTarget)
  const returnDocId = sectionScope.documentId ?? currentDocumentId ?? null
  const nextPendingReturnToc =
    reopenHeadingChat || !sectionScope.tocId || !returnDocId
      ? null
      : { documentId: returnDocId, tocId: sectionScope.tocId }
  useHistoryStore.setState({
    pendingCompare: null,
    returnToHeadingChat: null,
    pendingReturnToc: nextPendingReturnToc,
    sectionScope: INITIAL_HISTORY_SECTION_SCOPE
  })
  if (reopenHeadingChat && returnTarget) {
    headingChat.open({ kind: 'heading', headingId: returnTarget.tocId, focusComposer: true })
  }
  clearHistoryHash()
}

type WatchInternalOptions = {
  updateUrl?: boolean
  awaitDismiss?: boolean
  preserveCompareForReassign?: boolean
  inspectedEditVersion?: number | null
  resetCompare?: boolean
  extraPatch?: (s: HistorySessionState) => Partial<HistorySessionState>
}

export function createHistorySessionController(deps: {
  statelessPort: ProviderStatelessPort
  getDocumentId?: () => string | undefined
  getProviderStatus?: () => ProviderStatus
  getIsMobile?: () => boolean
  getAuthState?: () => { isSignedIn: boolean; loading: boolean; memberId?: string }
}): InternalHistorySessionController {
  const {
    statelessPort,
    getDocumentId = () => useStore.getState().settings.metadata?.documentId,
    getProviderStatus = () => useStore.getState().settings.providerStatus,
    getIsMobile = () => Boolean(useStore.getState().settings.editor.isMobile),
    getAuthState = () => {
      const auth = useAuthStore.getState()
      return {
        isSignedIn: Boolean(auth.profile?.id),
        loading: auth.loading,
        memberId: auth.profile?.id
      }
    }
  } = deps

  let disposed = false
  let sawDisconnect = getProviderStatus() === 'offline'
  let silentRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let restoreTimer: ReturnType<typeof setTimeout> | null = null

  let hadExplicitVersionOnMount =
    readEffectiveHistoryVersion(getLocationHash(), getLocationSearch()) != null
  let hasStartedInitialFetch = false
  let hasManualNavigation = false

  const readAuth = () => {
    const auth = getAuthState()
    const memberId =
      auth.memberId ?? (auth.isSignedIn ? useAuthStore.getState().profile?.id : undefined)
    return { isSignedIn: auth.isSignedIn, loading: auth.loading, memberId }
  }

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null): null => {
    if (timer != null) clearTimeout(timer)
    return null
  }

  const clearAllTimers = (): void => {
    deepLinkWalker.cancel()
    silentRefreshTimer = clearTimer(silentRefreshTimer)
    restoreTimer = clearTimer(restoreTimer)
    sectionTimeline.dispose()
    pendingCompareResolver.cancel()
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

  const syncWatchUrl = (version: number, updateUrl: boolean, awaitDismiss: boolean): void => {
    if (!updateUrl) return
    if (!awaitDismiss) {
      replaceHistoryHashVersion(version)
      return
    }
    void replaceHistoryHashVersionAsync(version, {
      shouldCommit: () => {
        if (disposed) return false
        const s = useHistoryStore.getState()
        return s.pendingWatchVersion != null
          ? s.pendingWatchVersion === version
          : s.active?.version === version
      }
    })
  }

  const buildWatchSideEffectsPatch = (
    s: HistorySessionState,
    version: number,
    options: WatchInternalOptions
  ): Partial<HistorySessionState> => {
    const sameAsCompareA =
      !options.preserveCompareForReassign &&
      s.compare.active &&
      (s.compare.baseItem?.version === version || s.compare.pendingBaseVersion === version)
    const nextInspected = options.inspectedEditVersion
    const updateInspected =
      nextInspected !== undefined && s.sectionScope.inspectedEditVersion !== nextInspected
    return {
      ...(options.resetCompare || sameAsCompareA ? { compare: INITIAL_HISTORY_COMPARE } : {}),
      ...(updateInspected
        ? { sectionScope: { ...s.sectionScope, inspectedEditVersion: nextInspected } }
        : {}),
      ...options.extraPatch?.(s)
    }
  }

  const watchInternal = (version: number, options: WatchInternalOptions = {}): void => {
    if (disposed) return
    deepLinkWalker.cancel()
    const { updateUrl = true, awaitDismiss = false } = options

    const cached = getCachedHistoryWatchItem(version)
    if (cached?.data) {
      const result = applyDecodedToEditor(useHistoryStore.getState().editor, cached)
      if (result !== 'decode_failed') {
        useHistoryStore.setState((s) => ({
          ...buildWatchSideEffectsPatch(s, version, options),
          active: mergeCachedWatchWithMetadata(s.list, s.sectionScope.timelineEntries, cached),
          pendingWatchVersion: null,
          loading: result === 'no_editor',
          ...(result === 'applied' ? { appliedVersion: version } : {})
        }))
        syncWatchUrl(version, updateUrl, awaitDismiss)
        if (
          result === 'applied' &&
          (!hasManualNavigation || useHistoryStore.getState().pendingCompare != null)
        ) {
          pendingCompareResolver.resolve()
        }
        return
      }
      evictHistoryDecodeCacheEntry(version)
    }

    useHistoryStore.setState((s) => ({
      ...buildWatchSideEffectsPatch(s, version, options),
      pendingWatchVersion: version,
      loading: true
    }))
    syncWatchUrl(version, updateUrl, awaitDismiss)
    sendHistoryWatchRequest(statelessPort, version, getDocumentId())
  }

  const watchOrSyncUrl = (
    state: HistorySessionState,
    version: number,
    options: WatchInternalOptions
  ): void => {
    if (state.active?.version !== version || state.pendingWatchVersion != null) {
      watchInternal(version, { updateUrl: true, ...options })
      return
    }
    useHistoryStore.setState((s) => {
      const patch = buildWatchSideEffectsPatch(s, version, options)
      return Object.keys(patch).length > 0 ? patch : s
    })
    syncWatchUrl(version, true, Boolean(options.awaitDismiss))
  }

  const watch = (
    version: number,
    options: { updateUrl?: boolean; awaitDismiss?: boolean } = {}
  ): void => {
    if (disposed) return
    hasManualNavigation = true
    watchInternal(version, { ...options, inspectedEditVersion: null })
  }

  const clearSectionScope = (): void => {
    if (disposed) return
    sectionTimeline.clear()
    pendingCompareResolver.onSectionScopeCleared()
    clearSectionScopeState()
  }

  const toggleSectionSubheadings = (): void => {
    if (disposed) return
    toggleSectionSubheadingsState()
  }

  const prepareCompareBase = (version: number, since: string | null) => {
    const cachedBase = resolveValidCachedBase(version)
    return {
      buildCompare: (s: HistorySessionState, resetCompare: boolean): HistoryCompareState =>
        buildCompareState(
          resetCompare ? INITIAL_HISTORY_COMPARE : s.compare,
          version,
          cachedBase,
          s,
          since
        ),
      fetchIfNeeded: () => {
        if (!cachedBase) {
          sendHistoryWatchRequest(statelessPort, version, getDocumentId())
        }
      }
    }
  }

  const enterCompare = (version: number, options?: EnterCompareOptions): boolean => {
    if (disposed) return false
    const current = useHistoryStore.getState()
    const targetBVersion = current.pendingWatchVersion ?? current.active?.version ?? null
    if (targetBVersion === version) return false

    const prepared = prepareCompareBase(version, options?.since ?? null)
    useHistoryStore.setState((s) => {
      const nextSectionScope = resolveNextSectionScope(
        s.sectionScope,
        options?.sectionTarget,
        options?.sectionScopePatch
      )
      return {
        compare: prepared.buildCompare(s, Boolean(options?.resetCompare)),
        ...(nextSectionScope !== s.sectionScope ? { sectionScope: nextSectionScope } : {}),
        ...(options?.clearPendingCompare ? { pendingCompare: null } : {}),
        ...(options?.returnToHeadingChat !== undefined
          ? { returnToHeadingChat: options.returnToHeadingChat }
          : {})
      }
    })
    prepared.fetchIfNeeded()
    return true
  }

  const inspectSectionEdit = (
    entry: SectionTimelineEntry,
    options?: { awaitDismiss?: boolean }
  ): void => {
    if (disposed) return
    hasManualNavigation = true
    const awaitDismiss = Boolean(options?.awaitDismiss)
    const state = useHistoryStore.getState()

    if (!state.compare.active || entry.beforeVersion == null) {
      watchOrSyncUrl(state, entry.version, {
        awaitDismiss,
        resetCompare: state.compare.active,
        inspectedEditVersion: entry.version
      })
      return
    }

    const headVersion = state.list[0]?.version ?? null
    const newestEditVersion =
      state.sectionScope.timelineEntries[0]?.version ??
      state.sectionScope.suggestedCompare?.lastEditVersion ??
      null
    const isNewestEditOnHead =
      newestEditVersion != null &&
      entry.version === newestEditVersion &&
      headVersion != null &&
      state.active?.version === headVersion &&
      state.pendingWatchVersion == null

    if (isNewestEditOnHead) {
      enterCompare(entry.beforeVersion, {
        resetCompare: true,
        since: null,
        sectionScopePatch: { inspectedEditVersion: entry.version }
      })
      return
    }

    const beforeVersion = entry.beforeVersion
    const prepared =
      beforeVersion !== entry.version ? prepareCompareBase(beforeVersion, null) : null
    watchOrSyncUrl(state, entry.version, {
      awaitDismiss,
      preserveCompareForReassign: prepared != null,
      inspectedEditVersion: entry.version,
      extraPatch: prepared ? (s) => ({ compare: prepared.buildCompare(s, true) }) : undefined
    })
    prepared?.fetchIfNeeded()
  }

  const compare = (action: HistoryCompareAction): void => {
    if (disposed) return
    const state = useHistoryStore.getState()
    switch (action.kind) {
      case 'toggle': {
        if (state.compare.active) {
          hasManualNavigation = true
          exitCompareState()
          return
        }
        const target = resolveCompareToggleTarget({
          activeVersion: state.active?.version,
          list: state.list,
          sectionScope: state.sectionScope
        })
        if (target) {
          hasManualNavigation = true
          enterCompare(target.baseVersion, {
            since: target.useSuggestedSince ? sectionTimeline.getSettledSince() : null,
            ...(state.sectionScope.tocId != null && target.inspectedEditVersion !== undefined
              ? { sectionScopePatch: { inspectedEditVersion: target.inspectedEditVersion } }
              : {})
          })
        }
        return
      }
      case 'pick-base':
        hasManualNavigation = true
        enterCompare(action.version, {
          since: null,
          ...(state.sectionScope.inspectedEditVersion != null
            ? { sectionScopePatch: { inspectedEditVersion: null } }
            : {})
        })
        return
      case 'show-whole-doc':
        hasManualNavigation = true
        clearSectionScope()
        return
      case 'step': {
        const total = state.compare.steps.length
        if (total <= 1) return
        hasManualNavigation = true
        const current = Math.max(0, Math.min(state.compare.activeStepIndex, total - 1))
        const next = (current + action.delta + total) % total
        useHistoryStore.setState((s) => ({ compare: { ...s.compare, activeStepIndex: next } }))
        announcePolite(`Change ${next + 1} of ${total}`)
        return
      }
      case 'exit':
        hasManualNavigation = true
        exitCompareState()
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
    exitHistoryView(getIsMobile, getDocumentId)
  }

  const fetchList = (): void => {
    if (disposed) return
    hasStartedInitialFetch = true
    const plan = pendingCompareResolver.planInitialFetch()
    hadExplicitVersionOnMount = plan.hadExplicitVersion
    const sectionTocId = plan.sectionFetch?.tocId ?? null

    useHistoryStore.setState((s) => ({
      silentListRefresh: false,
      loading: true,
      ...(sectionTocId && s.sectionScope.tocId === sectionTocId
        ? {
            sectionScope: {
              ...s.sectionScope,
              timelineStatus: 'loading',
              timelinePendingBefore: null
            }
          }
        : {})
    }))

    sendHistoryListRequest(statelessPort, plan.documentId, { since: plan.pendingSince })
    if (plan.sectionFetch) sectionTimeline.startForFetch(plan.sectionFetch)
    pendingCompareResolver.hydratePendingSectionLastLeft()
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
      sectionTimeline.requestSilentRefresh()
    }, SILENT_REFRESH_DEBOUNCE_MS)
  }

  const deepLinkWalker = createHistoryDeepLinkWalker({
    isDisposed: () => disposed,
    getLocationHash,
    getLocationSearch,
    loadOlder,
    watch: watchInternal
  })

  const sectionTimeline = createSectionTimeline({
    statelessPort,
    isDisposed: () => disposed,
    getDocumentId,
    getAuthState,
    onSettled: () => pendingCompareResolver.resolve()
  })

  const pendingCompareResolver = createPendingCompareResolver({
    statelessPort,
    isDisposed: () => disposed,
    getDocumentId,
    getLocationHash,
    getLocationSearch,
    readAuth,
    hasExplicitVersionOnMount: () => hadExplicitVersionOnMount,
    hasManualNavigation: () => hasManualNavigation,
    hasStartedInitialFetch: () => hasStartedInitialFetch,
    hasPendingTimelinePage1: () => sectionTimeline.hasPendingPage1(),
    isTimelineDeferred: () => sectionTimeline.isDeferred(),
    getSettledTimelineSince: () => sectionTimeline.getSettledSince(),
    refreshTimeline: sectionTimeline.refresh,
    watch: watchInternal,
    enterCompare
  })

  const wireHandlers = createHistoryWireHandlers({
    isDisposed: () => disposed,
    getDocumentId,
    getLocationHash,
    deepLinkWalker,
    clearRestoreTimer: () => {
      restoreTimer = clearTimer(restoreTimer)
    },
    requestSilentListRefresh,
    watch: watchInternal
  })

  const unsubMessage = statelessPort.onMessage((data) => {
    if (disposed) return
    if (sectionTimeline.handleMessage(data)) return
    const before = useHistoryStore.getState()
    wireHandlers.handleMessage(data)
    if (disposed) return
    const after = useHistoryStore.getState()
    if (
      after !== before &&
      (after.pendingCompare != null || (!hasManualNavigation && after.sectionScope.tocId != null))
    ) {
      pendingCompareResolver.resolve()
    }
  })
  const unsubLifecycle = statelessPort.onLifecycle({
    onDisconnect: () => {
      if (disposed) return
      sawDisconnect = true
      sectionTimeline.onDisconnect()
      useHistoryStore.setState((s) => ({
        pendingWatchVersion: null,
        silentListRefresh: false,
        compare: { ...s.compare, pendingBaseVersion: null },
        pagination: { ...s.pagination, pendingOlderBefore: null },
        ...(s.sectionScope.timelinePendingBefore != null
          ? { sectionScope: { ...s.sectionScope, timelinePendingBefore: null } }
          : {})
      }))
    },
    onConnect: () => {
      if (disposed) return
      const s = useHistoryStore.getState()
      if (!sawDisconnect && s.list.length > 0) return
      sawDisconnect = false
      if (s.list.length === 0 || s.loading) {
        fetchList()
      } else {
        sectionTimeline.onConnect()
      }
    }
  })

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearAllTimers()
    pendingCompareResolver.dispose()
    unsubMessage()
    unsubLifecycle()
  }

  return {
    watch,
    loadOlder,
    loadOlderSectionEdits: sectionTimeline.loadOlder,
    setSectionSidebarFilter: sectionTimeline.setSidebarFilter,
    inspectSectionEdit,
    compare,
    clearSectionScope,
    toggleSectionSubheadings,
    restore,
    exit,
    decode: decodeHistorySnapshot,
    fetchList,
    enterCompare,
    resolvePendingCompare: pendingCompareResolver.resolve,
    syncPendingCompare: pendingCompareResolver.sync,
    dispose
  }
}
