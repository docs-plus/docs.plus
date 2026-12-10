import { type HistorySessionState, setSectionSidebarFilterState, useHistoryStore } from '@stores'
import type { HistoryProfileMap } from '@types'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'

import {
  HISTORY_ERROR,
  type HistorySectionTimelineSuccessPayload,
  parseHistorySectionTimelinePayload,
  SECTION_TIMELINE_RETRY_ANON_MS,
  SECTION_TIMELINE_RETRY_SIGNED_IN_MS,
  sendHistorySectionTimelineRequest
} from '../historyStatelessWire'
import type { SectionTimelineCoverage, SectionTimelineEntry } from '../types'
import { mergeHistoryProfiles } from './listMerge'

/** Safety timeout for page-1 `section-timeline` before degrading cleanly to `All versions`. */
export const SECTION_TIMELINE_TIMEOUT_MS = 10_000

type Page1Phase =
  | { kind: 'idle' }
  | { kind: 'deferred'; tocId: string }
  | {
      kind: 'in-flight'
      tocId: string
      since: string | null
      silent: boolean
      retryOnDegraded: boolean
    }
  | { kind: 'retrying'; tocId: string; since: string | null }

interface HistorySectionTimeline {
  startForFetch(params: { tocId: string; since: string | null; defer: boolean }): void
  refresh(since: string | null): void
  requestSilentRefresh(): void
  loadOlder(): void
  setSidebarFilter(filter: 'section' | 'all'): void
  handleMessage(data: Record<string, unknown>): boolean
  onDisconnect(): void
  onConnect(): void
  hasPendingPage1(): boolean
  isDeferred(): boolean
  getSettledSince(): string | null
  clear(): void
  dispose(): void
}

function mergeSectionTimelineEntries(
  existing: readonly SectionTimelineEntry[],
  incoming: readonly SectionTimelineEntry[]
): SectionTimelineEntry[] {
  const byVersion = new Map<number, SectionTimelineEntry>()
  for (const entry of existing) byVersion.set(entry.version, entry)
  for (const entry of incoming) byVersion.set(entry.version, entry)
  return Array.from(byVersion.values()).sort((a, b) => b.version - a.version)
}

function mergeOlderSectionPage(
  state: HistorySessionState,
  payload: HistorySectionTimelineSuccessPayload
): Partial<HistorySessionState> {
  if (payload.degraded) {
    return {
      profiles: mergeHistoryProfiles(state.profiles, payload.profiles),
      sectionScope: { ...state.sectionScope, timelinePendingBefore: null }
    }
  }
  const mergedEntries = mergeSectionTimelineEntries(
    state.sectionScope.timelineEntries,
    payload.entries
  )
  const nextCoverage =
    payload.coverage === 'unprinted' && mergedEntries.length > 0
      ? 'partial-unprinted'
      : payload.coverage
  const prevOldest = state.sectionScope.oldestTrackedVersion
  const nextOldest =
    payload.oldestTrackedVersion != null && prevOldest != null
      ? Math.min(prevOldest, payload.oldestTrackedVersion)
      : (payload.oldestTrackedVersion ?? prevOldest)
  return {
    profiles: mergeHistoryProfiles(state.profiles, payload.profiles),
    sectionScope: {
      ...state.sectionScope,
      timelineEntries: mergedEntries,
      timelineHasMore: payload.hasMoreOlder,
      timelineNextBefore: payload.nextBeforeVersion,
      timelinePendingBefore: null,
      timelineHeadVersion: state.sectionScope.timelineHeadVersion ?? payload.headVersion,
      coverage: nextCoverage,
      oldestTrackedVersion: nextOldest
    }
  }
}

function mergePage1SectionReply(
  state: HistorySessionState,
  payload: HistorySectionTimelineSuccessPayload,
  options: { silent: boolean; userChoseSidebarFilter: boolean }
): Partial<HistorySessionState> {
  let nextEntries = mergeSectionTimelineEntries([], payload.entries)
  let nextHasMore = payload.hasMoreOlder
  let nextBefore = payload.nextBeforeVersion
  let nextCoverage = payload.coverage
  let nextOldest = payload.oldestTrackedVersion

  if (options.silent) {
    const prevHead = state.sectionScope.timelineHeadVersion
    const prevOldest = state.sectionScope.oldestTrackedVersion
    const newFloor = payload.oldestTrackedVersion ?? payload.nextBeforeVersion
    const overlapsPrevHead = prevHead != null && newFloor != null && newFloor <= prevHead
    const scannedBelowPage1 = prevOldest != null && newFloor != null && prevOldest < newFloor
    const olderKept =
      newFloor != null
        ? state.sectionScope.timelineEntries.filter((entry) => entry.version < newFloor)
        : []
    if (overlapsPrevHead && (olderKept.length > 0 || scannedBelowPage1)) {
      nextEntries = mergeSectionTimelineEntries(olderKept, payload.entries)
      nextHasMore = state.sectionScope.timelineHasMore
      nextBefore = state.sectionScope.timelineNextBefore
      nextCoverage = state.sectionScope.coverage ?? payload.coverage
      nextOldest = state.sectionScope.oldestTrackedVersion ?? payload.oldestTrackedVersion
    }
  }

  const newestEntry = nextEntries[0] ?? null
  const suggested = payload.suggestedCompare ?? null
  const nextSidebarFilter =
    !options.silent &&
    !options.userChoseSidebarFilter &&
    (nextCoverage === 'unprinted' || nextEntries.length === 0)
      ? 'all'
      : state.sectionScope.sidebarFilter

  return {
    profiles: mergeHistoryProfiles(state.profiles, payload.profiles),
    sectionScope: {
      ...state.sectionScope,
      timelineStatus: 'ready',
      timelineEntries: nextEntries,
      timelineHasMore: nextHasMore,
      timelineNextBefore: nextBefore,
      timelinePendingBefore: null,
      timelineHeadVersion: payload.headVersion,
      coverage: nextCoverage,
      oldestTrackedVersion: nextOldest,
      suggestedCompare: suggested ?? state.sectionScope.suggestedCompare,
      lastEditVersion: suggested?.lastEditVersion ?? newestEntry?.version ?? null,
      lastEditAt: suggested?.lastEditAt ?? newestEntry?.createdAt ?? null,
      sidebarFilter: nextSidebarFilter
    }
  }
}

export function createSectionTimeline(deps: {
  statelessPort: ProviderStatelessPort
  isDisposed: () => boolean
  getDocumentId: () => string | undefined
  getAuthState: () => { isSignedIn: boolean; loading: boolean }
  onSettled: () => void
}): HistorySectionTimeline {
  let phase: Page1Phase = { kind: 'idle' }
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastPage1Request: { tocId: string; since: string | null } | null = null
  let settledSince: string | null = null
  let userChoseSidebarFilter = false

  const clearTimer = (): void => {
    if (timer != null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const lastSinceFor = (tocId: string): string | null =>
    lastPage1Request?.tocId === tocId ? lastPage1Request.since : null

  const markDegraded = (
    tocId: string,
    patch?: { coverage?: SectionTimelineCoverage; profiles?: HistoryProfileMap }
  ): void => {
    useHistoryStore.setState((s) => {
      if (s.sectionScope.tocId !== tocId) return s
      const nextProfiles = patch?.profiles
        ? mergeHistoryProfiles(s.profiles, patch.profiles)
        : s.profiles
      return {
        ...(nextProfiles !== s.profiles ? { profiles: nextProfiles } : {}),
        sectionScope: {
          ...s.sectionScope,
          timelineStatus: 'degraded',
          timelinePendingBefore: null,
          ...(patch?.coverage !== undefined ? { coverage: patch.coverage } : {}),
          sidebarFilter: userChoseSidebarFilter ? s.sectionScope.sidebarFilter : 'all'
        }
      }
    })
    deps.onSettled()
  }

  const degradePage1 = (
    tocId: string,
    silent: boolean,
    patch?: { coverage?: SectionTimelineCoverage; profiles?: HistoryProfileMap }
  ): void => {
    if (silent && useHistoryStore.getState().sectionScope.timelineStatus === 'ready') return
    markDegraded(tocId, patch)
  }

  const armSafetyTimeout = (tocId: string, expectedKind: 'deferred' | 'in-flight'): void => {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      if (deps.isDisposed()) return
      if (phase.kind !== expectedKind || phase.tocId !== tocId) return
      phase = { kind: 'idle' }
      markDegraded(tocId)
    }, SECTION_TIMELINE_TIMEOUT_MS)
  }

  const sendPage1 = (params: {
    tocId: string
    since: string | null
    silent: boolean
    retryOnDegraded: boolean
    writeLoading?: boolean
  }): void => {
    if (deps.isDisposed()) return
    clearTimer()
    lastPage1Request = { tocId: params.tocId, since: params.since }
    phase = {
      kind: 'in-flight',
      tocId: params.tocId,
      since: params.since,
      silent: params.silent,
      retryOnDegraded: params.retryOnDegraded
    }

    if (!params.silent) {
      if (params.writeLoading !== false) {
        useHistoryStore.setState((s) => {
          if (s.sectionScope.tocId !== params.tocId) return s
          return {
            sectionScope: {
              ...s.sectionScope,
              timelineStatus: 'loading',
              timelinePendingBefore: null
            }
          }
        })
      }
      armSafetyTimeout(params.tocId, 'in-flight')
    }

    sendHistorySectionTimelineRequest(deps.statelessPort, {
      documentId: deps.getDocumentId(),
      tocId: params.tocId,
      since: params.since
    })
  }

  const claimPage1 = (
    tocId: string,
    since: string | undefined
  ): { tocId: string; since: string | null; silent: boolean; retryOnDegraded: boolean } | null => {
    if (phase.kind !== 'in-flight') return null
    const incomingSince = since ?? null
    if (phase.tocId !== tocId || phase.since !== incomingSince) return null
    const claimed = phase
    clearTimer()
    phase = { kind: 'idle' }
    settledSince = incomingSince
    return claimed
  }

  const scheduleDegradedRetry = (tocId: string, since: string | null): boolean => {
    if (deps.isDisposed()) return false
    clearTimer()
    phase = { kind: 'retrying', tocId, since }
    const retryDelayMs = deps.getAuthState().isSignedIn
      ? SECTION_TIMELINE_RETRY_SIGNED_IN_MS
      : SECTION_TIMELINE_RETRY_ANON_MS
    timer = setTimeout(() => {
      timer = null
      if (deps.isDisposed()) return
      if (phase.kind !== 'retrying' || phase.tocId !== tocId) return
      if (useHistoryStore.getState().sectionScope.tocId !== tocId) {
        phase = { kind: 'idle' }
        return
      }
      sendPage1({ tocId, since, silent: false, retryOnDegraded: false })
    }, retryDelayMs)
    return true
  }

  const startForFetch = (params: { tocId: string; since: string | null; defer: boolean }): void => {
    if (deps.isDisposed()) return
    if (params.defer) {
      clearTimer()
      phase = { kind: 'deferred', tocId: params.tocId }
      armSafetyTimeout(params.tocId, 'deferred')
      return
    }
    sendPage1({
      tocId: params.tocId,
      since: params.since,
      silent: false,
      retryOnDegraded: true,
      writeLoading: false
    })
  }

  const refresh = (since: string | null): void => {
    const { tocId, timelineStatus } = useHistoryStore.getState().sectionScope
    if (!tocId) return
    const wasDeferred = phase.kind === 'deferred' && phase.tocId === tocId
    if (!wasDeferred && (!since || timelineStatus === 'degraded')) return
    if (!wasDeferred && lastPage1Request?.tocId === tocId && lastPage1Request.since === since) {
      return
    }
    sendPage1({ tocId, since, silent: false, retryOnDegraded: true })
  }

  const requestSilentRefresh = (): void => {
    if (deps.isDisposed()) return
    const s = useHistoryStore.getState().sectionScope
    if (
      !s.tocId ||
      s.timelineStatus !== 'ready' ||
      s.timelinePendingBefore != null ||
      phase.kind !== 'idle'
    ) {
      return
    }
    sendPage1({
      tocId: s.tocId,
      since: lastSinceFor(s.tocId),
      silent: true,
      retryOnDegraded: false
    })
  }

  const loadOlder = (): void => {
    if (deps.isDisposed()) return
    const { sectionScope } = useHistoryStore.getState()
    if (
      !sectionScope.tocId ||
      !sectionScope.timelineHasMore ||
      sectionScope.timelineNextBefore == null ||
      sectionScope.timelinePendingBefore != null
    ) {
      return
    }
    const beforeVersion = sectionScope.timelineNextBefore
    useHistoryStore.setState((s) => ({
      sectionScope: { ...s.sectionScope, timelinePendingBefore: beforeVersion }
    }))
    sendHistorySectionTimelineRequest(deps.statelessPort, {
      documentId: deps.getDocumentId(),
      tocId: sectionScope.tocId,
      beforeVersion
    })
  }

  const setSidebarFilter = (filter: 'section' | 'all'): void => {
    if (deps.isDisposed()) return
    userChoseSidebarFilter = true
    setSectionSidebarFilterState(filter)
  }

  const handleMessage = (data: Record<string, unknown>): boolean => {
    const payload = parseHistorySectionTimelinePayload(data)
    if (!payload) return false
    if (deps.isDisposed()) return true

    const state = useHistoryStore.getState()
    const activeTocId = state.sectionScope.tocId
    if (!activeTocId) return true
    const currentDocId = deps.getDocumentId()
    if (payload.documentId != null && currentDocId && payload.documentId !== currentDocId) {
      return true
    }
    if (payload.tocId != null && payload.tocId !== activeTocId) return true

    if (payload.beforeVersion != null) {
      if (state.sectionScope.timelinePendingBefore !== payload.beforeVersion) return true
      if (payload.error === HISTORY_ERROR) {
        useHistoryStore.setState((s) => ({
          sectionScope: { ...s.sectionScope, timelinePendingBefore: null }
        }))
      } else {
        useHistoryStore.setState((s) => mergeOlderSectionPage(s, payload))
      }
      return true
    }

    const match = claimPage1(payload.tocId ?? activeTocId, payload.since)
    if (!match) return true

    if (payload.error === HISTORY_ERROR) {
      degradePage1(activeTocId, match.silent)
      return true
    }

    if (payload.degraded) {
      if (
        match.retryOnDegraded &&
        !match.silent &&
        scheduleDegradedRetry(match.tocId, match.since)
      ) {
        return true
      }
      degradePage1(payload.tocId, match.silent, {
        coverage: payload.coverage,
        profiles: payload.profiles
      })
      return true
    }

    useHistoryStore.setState((s) =>
      mergePage1SectionReply(s, payload, { silent: match.silent, userChoseSidebarFilter })
    )
    if (!match.silent) deps.onSettled()
    return true
  }

  const onDisconnect = (): void => {
    clearTimer()
    if (phase.kind !== 'deferred') phase = { kind: 'idle' }
  }

  const onConnect = (): void => {
    const { tocId, timelineStatus } = useHistoryStore.getState().sectionScope
    if (!tocId) return
    if (phase.kind === 'deferred' && phase.tocId === tocId) {
      armSafetyTimeout(tocId, 'deferred')
      return
    }
    if (timelineStatus === 'loading' || timelineStatus === 'idle') {
      sendPage1({
        tocId,
        since: lastSinceFor(tocId),
        silent: false,
        retryOnDegraded: true
      })
    }
  }

  const clear = (): void => {
    clearTimer()
    phase = { kind: 'idle' }
    lastPage1Request = null
    settledSince = null
    userChoseSidebarFilter = false
  }

  const dispose = (): void => {
    clearTimer()
    phase = { kind: 'idle' }
  }

  return {
    startForFetch,
    refresh,
    requestSilentRefresh,
    loadOlder,
    setSidebarFilter,
    handleMessage,
    onDisconnect,
    onConnect,
    hasPendingPage1: () => phase.kind !== 'idle',
    isDeferred: () => phase.kind === 'deferred',
    getSettledSince: () => settledSince,
    clear,
    dispose
  }
}
