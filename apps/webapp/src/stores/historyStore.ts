import type {
  CompareChangeStep,
  CompareSinceOrigin,
  HistorySectionScopeState,
  PendingCompare,
  SectionSuggestedCompare,
  SectionTimelineChangeKind,
  SectionTimelineCoverage,
  SectionTimelineEntry
} from '@components/pages/history/types'
import * as toast from '@components/toast'
import {
  getResolvedLastLeft,
  isValidIsoTimestamp,
  isValidSectionTocId,
  sectionChanges
} from '@services/sectionChanges'
import type { Editor } from '@tiptap/react'
import type { ClientAuthorBinding, HistoryAnchor, HistoryItem, HistoryProfileMap } from '@types'
import { create, type StoreApi, type UseBoundStore } from 'zustand'

import { useStore } from './useStore'
import { selectDocumentId } from './workspace'

export type {
  HistorySectionScopeState,
  SectionSuggestedCompare,
  SectionTimelineChangeKind,
  SectionTimelineCoverage,
  SectionTimelineEntry
}

export interface HistoryCompareState {
  readonly active: boolean
  /** Compare's A side, held whole: list rows carry no `data`, so a version number cannot decode. */
  readonly baseItem: HistoryItem | null
  /** Version of the second in-flight watch that fills `baseItem`. */
  readonly pendingBaseVersion: number | null
  /** Last left instant for the active Compare view, driving the shared banner copy. */
  readonly since: string | null
  /** Stepper targets from the current Compare diff, in document order. */
  readonly steps: readonly CompareChangeStep[]
  /** Zero-based active step index into `steps` (-1 when empty). */
  readonly activeStepIndex: number
  /** True when block-sharded diffing fell back to a coarse span for a huge block. */
  readonly coarse: boolean
}

export interface HistoryPaginationState {
  readonly hasMore: boolean
  readonly nextBefore: number | null
  readonly pendingOlderBefore: number | null
}

export interface HistorySessionState {
  readonly list: readonly HistoryItem[]
  readonly active: HistoryItem | null
  /** Version currently hydrated into `editor`; null until applied or after decode failure / editor swap. */
  readonly appliedVersion: number | null
  readonly profiles: HistoryProfileMap
  readonly clientAuthors: readonly ClientAuthorBinding[]
  readonly loading: boolean
  readonly restoring: boolean
  readonly editor: Editor | null
  /** Last `history.watch` version asked for — ignore older `history.watch` payloads. */
  readonly pendingWatchVersion: number | null
  /** Single unified pending Compare intent (whole-doc `since` or section-scoped `section`). */
  readonly pendingCompare: PendingCompare | null
  /** Originating Heading chat target to refocus on desktop "Back to document", scoped by document. */
  readonly returnToHeadingChat: { readonly documentId: string; readonly tocId: string } | null
  /** Section target to scroll to and unfold after leaving History back to the live pad, scoped by document. */
  readonly pendingReturnToc: { readonly documentId: string; readonly tocId: string } | null
  /** The server's Anchor for one `since`, from a list reply that echoed it. Never part of `list`. */
  readonly anchor: HistoryAnchor | null
  /** A background `document:saved` re-list is in flight; its failure must not blank the sidebar. */
  readonly silentListRefresh: boolean
  readonly compare: HistoryCompareState
  readonly sectionScope: HistorySectionScopeState
  readonly pagination: HistoryPaginationState
}

export const INITIAL_HISTORY_COMPARE: HistoryCompareState = {
  active: false,
  baseItem: null,
  pendingBaseVersion: null,
  since: null,
  steps: [],
  activeStepIndex: -1,
  coarse: false
}

export const INITIAL_HISTORY_SECTION_SCOPE: HistorySectionScopeState = {
  documentId: null,
  tocId: null,
  headingText: null,
  sectionStatus: null,
  hasSubheadings: false,
  includeSubheadings: false,
  includeSubheadingsUserChoice: false,
  sidebarFilter: 'section',
  timelineStatus: 'idle',
  timelineEntries: [],
  timelineHasMore: false,
  timelineNextBefore: null,
  timelinePendingBefore: null,
  timelineHeadVersion: null,
  coverage: null,
  oldestTrackedVersion: null,
  suggestedCompare: null,
  inspectedEditVersion: null,
  lastEditAt: null,
  lastEditVersion: null
}

export const INITIAL_HISTORY_PAGINATION: HistoryPaginationState = {
  hasMore: false,
  nextBefore: null,
  pendingOlderBefore: null
}

export function createInitialHistoryState(
  overrides?: Partial<HistorySessionState>
): HistorySessionState {
  return {
    list: [],
    active: null,
    appliedVersion: null,
    profiles: {},
    clientAuthors: [],
    loading: true,
    restoring: false,
    editor: null,
    pendingWatchVersion: null,
    pendingCompare: null,
    returnToHeadingChat: null,
    pendingReturnToc: null,
    anchor: null,
    silentListRefresh: false,
    compare: INITIAL_HISTORY_COMPARE,
    sectionScope: INITIAL_HISTORY_SECTION_SCOPE,
    pagination: INITIAL_HISTORY_PAGINATION,
    ...overrides
  }
}

/**
 * Standalone History store — kept zero-Yjs / zero-TipTap at runtime so Home `/`
 * (`NotificationPanel`) never bundles the History/Yjs/diff engine.
 */
export const useHistoryStore: UseBoundStore<StoreApi<HistorySessionState>> =
  create<HistorySessionState>(() => createInitialHistoryState())

// Optional cleanup hooks registered lazily by `#history` modules (`historyDecodeCache`,
// `historySession`) so `SIGNED_OUT` on Home `/` clears 16 MB decode cache & timers without
// statically importing Yjs into the Home bundle.
const signOutCleanups = new Set<() => void>()

export function registerHistorySignOutCleanup(fn: () => void): () => void {
  signOutCleanups.add(fn)
  return () => {
    signOutCleanups.delete(fn)
  }
}

/** Shared monotonic token so the newest `armCompareSince` / `armCompareSection` always wins. */
let armToken = 0
let armSinceInFlightKey: string | null = null
let armSinceInFlightPromise: Promise<void> | null = null

export function cancelPendingCompareArm(): void {
  armToken += 1
  armSinceInFlightKey = null
  armSinceInFlightPromise = null
}

export function resetHistoryOnSignOut(): void {
  cancelPendingCompareArm()
  for (const cleanup of Array.from(signOutCleanups)) {
    cleanup()
  }
  useHistoryStore.setState(createInitialHistoryState())
}

/** Shared Compare exit routine reconciling `inspectedEditVersion` for both active controller and proxy fallback. */
export function exitCompareState(): void {
  useHistoryStore.setState((s) => ({
    compare: INITIAL_HISTORY_COMPARE,
    ...(s.sectionScope.tocId != null && s.sectionScope.inspectedEditVersion != null
      ? {
          sectionScope: {
            ...s.sectionScope,
            inspectedEditVersion: s.sectionScope.timelineEntries.some(
              (entry) => entry.version === s.active?.version
            )
              ? (s.active?.version ?? null)
              : null
          }
        }
      : {})
  }))
}

/** Shared section sub-heading toggle routine for both the active controller and the unmounted proxy fallback. */
export function toggleSectionSubheadingsState(): void {
  useHistoryStore.setState((s) => ({
    sectionScope: {
      ...s.sectionScope,
      includeSubheadings: !s.sectionScope.includeSubheadings,
      includeSubheadingsUserChoice: true
    }
  }))
}

export function setSectionSidebarFilterState(filter: 'section' | 'all'): void {
  useHistoryStore.setState((s) =>
    s.sectionScope.sidebarFilter === filter
      ? s
      : { sectionScope: { ...s.sectionScope, sidebarFilter: filter } }
  )
}

const setWholeDocPending = (pendingCompare: PendingCompare | null): void => {
  useHistoryStore.setState({
    pendingCompare,
    sectionScope: INITIAL_HISTORY_SECTION_SCOPE,
    returnToHeadingChat: null
  })
}

/**
 * Used by `NotificationPanel` (Home `/` & Pad) and `#history?compare=since` deep links.
 * Uses immutable `baselineAt` when provided; otherwise resolves `Last left` via
 * single-flight `sectionChanges.resolveLastLeft`.
 */
export function armCompareSince(args: {
  documentId: string | null
  memberId?: string
  baselineAt?: string | null
  origin?: CompareSinceOrigin
}): Promise<void> {
  const { documentId, memberId, baselineAt, origin = 'notification' } = args

  // Prefer the immutable baseline stamped on the notification row so a brief
  // reconnect before clicking never erases the compare window.
  if (documentId && isValidIsoTimestamp(baselineAt)) {
    cancelPendingCompareArm()
    setWholeDocPending({ kind: 'since', documentId, since: baselineAt, origin })
    return Promise.resolve()
  }

  // Missing documentId or signed-out reader: open History quietly without compare.
  if (!documentId || !memberId) {
    cancelPendingCompareArm()
    setWholeDocPending(null)
    return Promise.resolve()
  }

  const key = `${documentId}:${memberId}`
  if (armSinceInFlightKey === key && armSinceInFlightPromise) {
    return armSinceInFlightPromise
  }

  const token = ++armToken
  armSinceInFlightKey = key
  // Synchronous clear before the async read so a stale pendingCompare cannot arm while in flight.
  setWholeDocPending(null)

  const request = (async () => {
    try {
      const { lastLeft, error } = await sectionChanges.resolveLastLeft(documentId, memberId)
      if (token !== armToken || error) return
      if (!lastLeft) {
        toast.Info('No earlier visit to compare against.')
        return
      }
      setWholeDocPending({ kind: 'since', documentId, since: lastLeft, origin })
    } finally {
      if (token === armToken) {
        armSinceInFlightKey = null
        armSinceInFlightPromise = null
      }
    }
  })()

  armSinceInFlightPromise = request
  return request
}

/** Arms section-scoped History compare; `markViewed` waits for `useHistorySession` mount. */
export async function armCompareSection(args: {
  tocId: string
  headingText?: string | null
  documentId?: string | null
  since?: string | null
  returnToHeadingChat?: boolean
  fromMobileChat?: boolean
}): Promise<void> {
  const initialStoreDocId = selectDocumentId(useStore.getState())
  const documentId = args.documentId ?? initialStoreDocId ?? null
  if (!documentId || !isValidSectionTocId(args.tocId)) return

  const token = ++armToken
  armSinceInFlightKey = null
  armSinceInFlightPromise = null

  const resolvedSince = args.since === undefined ? getResolvedLastLeft(documentId) : args.since

  useHistoryStore.setState({
    sectionScope: {
      ...INITIAL_HISTORY_SECTION_SCOPE,
      documentId,
      tocId: args.tocId,
      headingText: args.headingText?.trim() || null
    },
    pendingCompare: {
      kind: 'section',
      documentId,
      tocId: args.tocId,
      since: resolvedSince,
      ...(args.returnToHeadingChat ? { returnToHeadingChat: true } : {})
    },
    returnToHeadingChat: args.returnToHeadingChat ? { documentId, tocId: args.tocId } : null
  })

  const isStillCurrentDoc = () => {
    const currentStoreDocId = selectDocumentId(useStore.getState())
    if (initialStoreDocId) return currentStoreDocId === documentId
    return !currentStoreDocId || currentStoreDocId === documentId
  }

  if (args.fromMobileChat) {
    // Dynamic imports keep Home `/` free of headingChat & chatroom pane modules.
    const [{ headingChat }, { whenPaneStackSettles }] = await Promise.all([
      import('@services/headingChat'),
      import('@components/chatroom/hooks/useChatPaneHistory')
    ])
    if (token !== armToken || !isStillCurrentDoc()) return
    headingChat.close('silent')
    await whenPaneStackSettles()
    if (token !== armToken || !isStillCurrentDoc()) return
  }

  if (typeof window !== 'undefined') {
    window.location.hash = `history?section=${encodeURIComponent(args.tocId)}`
  }
}
