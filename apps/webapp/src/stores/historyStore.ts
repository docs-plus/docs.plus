import type {
  CompareChangeStep,
  CompareDiffState,
  CompareSinceOrigin,
  PendingCompare,
  SectionCompareStatus
} from '@components/pages/history/types'
import * as toast from '@components/toast'
import {
  isValidIsoTimestamp,
  isValidSectionTocId,
  sectionChanges,
  useSectionChanges
} from '@services/sectionChanges'
import type { Editor } from '@tiptap/react'
import type { ClientAuthorBinding, HistoryAnchor, HistoryItem, HistoryProfileMap } from '@types'
import { create, type StoreApi, type UseBoundStore } from 'zustand'

import { useStore } from './useStore'
import { selectDocumentId } from './workspace'

export type {
  CompareChangeStep,
  CompareDiffState,
  CompareSinceOrigin,
  PendingCompare,
  SectionCompareStatus
}

export interface HistoryCompareState {
  readonly active: boolean
  /** Compare's A side, held whole: list rows carry no `data`, so a version number cannot decode. */
  readonly baseItem: HistoryItem | null
  /** Version of the second in-flight watch that fills `baseItem`. */
  readonly pendingBaseVersion: number | null
  /** Last left instant for the active Compare view, driving the shared banner copy. */
  readonly since: string | null
  /** Active section `toc-id` filter while viewing History at a Section (`null` = whole document). */
  readonly sectionTocId: string | null
  /** Stepper targets from the current Compare diff, in document order. */
  readonly steps: readonly CompareChangeStep[]
  /** Zero-based active step index into `steps` (-1 when empty). */
  readonly activeStepIndex: number
  /** True when block-sharded diffing fell back to a coarse span for a huge block. */
  readonly coarse: boolean
  /** Outcome of a section-scoped Compare diff (`null` in whole-document mode). */
  readonly sectionStatus: SectionCompareStatus | null
  /** Heading label of the active section-scoped Compare target, if resolved. */
  readonly sectionHeadingText: string | null
}

export interface HistoryPaginationState {
  readonly hasMore: boolean
  readonly nextBefore: number | null
  readonly pendingOlderBefore: number | null
}

export interface HistorySessionState {
  readonly list: readonly HistoryItem[]
  readonly active: HistoryItem | null
  readonly profiles: HistoryProfileMap
  readonly clientAuthors: readonly ClientAuthorBinding[]
  readonly loading: boolean
  readonly restoring: boolean
  readonly editor: Editor | null
  /** Last `history.watch` version asked for — ignore older `history.watch` payloads. */
  readonly pendingWatchVersion: number | null
  /** Single unified pending Compare intent (whole-doc `since` or section-scoped `section`). */
  readonly pendingCompare: PendingCompare | null
  /** Originating Heading chat `toc-id` to refocus on desktop "Back to document". */
  readonly returnToHeadingChatTocId: string | null
  /** The server's Anchor for one `since`, from a list reply that echoed it. Never part of `list`. */
  readonly anchor: HistoryAnchor | null
  /** A background `document:saved` re-list is in flight; its failure must not blank the sidebar. */
  readonly silentListRefresh: boolean
  readonly compare: HistoryCompareState
  readonly pagination: HistoryPaginationState
}

export const INITIAL_HISTORY_COMPARE: HistoryCompareState = {
  active: false,
  baseItem: null,
  pendingBaseVersion: null,
  since: null,
  sectionTocId: null,
  steps: [],
  activeStepIndex: -1,
  coarse: false,
  sectionStatus: null,
  sectionHeadingText: null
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
    profiles: {},
    clientAuthors: [],
    loading: true,
    restoring: false,
    editor: null,
    pendingWatchVersion: null,
    pendingCompare: null,
    returnToHeadingChatTocId: null,
    anchor: null,
    silentListRefresh: false,
    compare: INITIAL_HISTORY_COMPARE,
    pagination: INITIAL_HISTORY_PAGINATION,
    ...overrides
  }
}

/**
 * Standalone atomic History store — extracted out of global `useStore` and kept 100%
 * zero-Yjs / zero-TipTap at runtime so Home `/` (`NotificationPanel`) never bundles
 * the History/Yjs/diff engine.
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

/** Called on `SIGNED_OUT`: resets store, clears pending compare, and invokes `#history` cleanups. */
export function resetHistoryOnSignOut(): void {
  armSinceToken += 1
  armSinceInFlightKey = null
  for (const cleanup of Array.from(signOutCleanups)) {
    cleanup()
  }
  useHistoryStore.setState(createInitialHistoryState())
}

/** The newest View owns the slot, whatever order two async reads land in. */
let armSinceToken = 0
let armSinceInFlightKey: string | null = null

/**
 * Used by `NotificationPanel` (Home `/` & Pad) and `#history?compare=since` deep links.
 * Uses immutable `baselineAt` when provided; otherwise resolves `Last left` via
 * single-flight `sectionChanges.resolveLastLeft`.
 */
export async function armCompareSince(args: {
  documentId: string | null
  memberId?: string
  baselineAt?: string | null
  origin?: CompareSinceOrigin
}): Promise<void> {
  const { documentId, memberId, baselineAt, origin = 'notification' } = args

  if (!documentId) {
    armSinceToken += 1
    armSinceInFlightKey = null
    useHistoryStore.setState({ pendingCompare: null })
    return
  }

  // Prefer the immutable baseline stamped on the notification row so a brief
  // reconnect before clicking never erases the compare window.
  if (isValidIsoTimestamp(baselineAt)) {
    armSinceToken += 1
    armSinceInFlightKey = null
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'since',
        documentId,
        since: baselineAt,
        origin
      }
    })
    return
  }

  // Signed-out reader: no membership row to read; open History quietly without compare.
  if (!memberId) {
    armSinceToken += 1
    armSinceInFlightKey = null
    useHistoryStore.setState({ pendingCompare: null })
    return
  }

  const key = `${documentId}:${memberId}`
  if (armSinceInFlightKey === key) return

  const token = ++armSinceToken
  armSinceInFlightKey = key
  // Synchronous clear before the async read so a stale pendingCompare cannot arm while in flight.
  useHistoryStore.setState({ pendingCompare: null })

  try {
    const { lastLeft, error } = await sectionChanges.resolveLastLeft(documentId, memberId)
    if (token !== armSinceToken) return
    if (error) return

    if (!lastLeft) {
      toast.Info('No earlier visit to compare against.')
      return
    }
    useHistoryStore.setState({
      pendingCompare: {
        kind: 'since',
        documentId,
        since: lastLeft,
        origin
      }
    })
  } finally {
    if (token === armSinceToken) armSinceInFlightKey = null
  }
}

/**
 * Used by `TocContextMenu` and `SectionChangeLine`. Marks viewed, sets `pendingCompare`
 * (`kind: 'section'`), closes mobile Chat pane via Part A `headingChat.close('silent')` +
 * `whenPaneStackSettles()` when `fromMobileChat` is true, then navigates to `#history`.
 */
export async function armCompareSection(args: {
  tocId: string
  documentId?: string | null
  since?: string | null
  returnToHeadingChat?: boolean
  fromMobileChat?: boolean
}): Promise<void> {
  const documentId = args.documentId ?? selectDocumentId(useStore.getState()) ?? null
  if (!documentId || !isValidSectionTocId(args.tocId)) return

  let resolvedSince: string | null = args.since ?? null
  if (args.since === undefined) {
    const sc = useSectionChanges.getState()
    if (sc.visitKey?.endsWith(`:${documentId}`) && sc.lastLeftStatus === 'resolved') {
      resolvedSince = sc.lastLeft
    }
  }

  sectionChanges.markViewed(args.tocId)
  useHistoryStore.setState({
    pendingCompare: {
      kind: 'section',
      documentId,
      tocId: args.tocId,
      since: resolvedSince,
      ...(args.returnToHeadingChat ? { returnToHeadingChat: true } : {})
    }
  })

  if (args.fromMobileChat) {
    // Dynamic imports keep Home `/` free of headingChat & chatroom pane modules.
    const [{ headingChat }, { whenPaneStackSettles }] = await Promise.all([
      import('@services/headingChat'),
      import('@components/chatroom/hooks/useChatPaneHistory')
    ])
    headingChat.close('silent')
    await whenPaneStackSettles()
  }

  if (typeof window !== 'undefined') {
    window.location.hash = 'history'
  }
}
