import type {
  CompareChangeStep,
  CompareDiffState,
  CompareSinceOrigin,
  PendingCompare,
  PendingCompareSection,
  PendingCompareSince,
  SectionCompareStatus
} from '@components/pages/history/types'
import { Editor } from '@tiptap/react'
import { ClientAuthorBinding, HistoryAnchor, HistoryItem, HistoryProfileMap } from '@types'
import { immer } from 'zustand/middleware/immer'

export type {
  CompareChangeStep,
  CompareDiffState,
  CompareSinceOrigin,
  PendingCompare,
  PendingCompareSection,
  PendingCompareSince,
  SectionCompareStatus
}

interface IHistoryStore {
  historyList: HistoryItem[]
  activeHistory: HistoryItem | null
  /** Uid -> author, shipped beside the list rather than repeated on every row. */
  profiles: HistoryProfileMap
  /** Yjs clientID -> person, per document. Ships once beside `profiles`. */
  clientAuthors: ClientAuthorBinding[]
  loadingHistory: boolean
  editor: Editor | null
  /** Last `history.watch` version we asked for — ignore older `history.watch` payloads (race). */
  pendingWatchVersion: number | null
  compareMode: boolean
  /** Compare's A side, held whole: list rows carry no `data`, so a version number cannot decode. */
  compareBaseItem: HistoryItem | null
  /** Version of the second in-flight watch that fills `compareBaseItem`. */
  pendingCompareVersion: number | null
  /**
   * Single unified pending Compare intent (whole-doc `since` or section-scoped `section`).
   * Writing either slot overwrites this one source of truth, preventing precedence conflicts.
   * Survives `resetHistorySessionForMount` for matching documents; cleared on mismatch or exit.
   */
  pendingCompare: PendingCompare | null
  /** Mirror of `pendingCompare` when `kind === 'since'` for backwards-compatible selectors. */
  pendingCompareSince: PendingCompareSince | null
  /** Mirror of `pendingCompare` when `kind === 'section'` for backwards-compatible selectors. */
  pendingCompareSection: PendingCompareSection | null
  /** Last left instant for the active Compare view, driving the shared banner copy. */
  compareSince: string | null
  /** Active section `toc-id` filter while viewing History at a Section (`null` = whole document). */
  compareSectionTocId: string | null
  /** Originating Heading chat `toc-id` to refocus on desktop "Back to document". */
  returnToHeadingChatTocId: string | null
  /** Stepper targets from the current Compare diff, in document order. */
  compareSteps: CompareChangeStep[]
  /** Zero-based active step index into `compareSteps` (-1 when empty). */
  compareActiveStepIndex: number
  /** True when block-sharded diffing fell back to a coarse span for a huge block. */
  compareCoarse: boolean
  /** Outcome of a section-scoped Compare diff (`null` in whole-document mode). */
  compareSectionStatus: SectionCompareStatus | null
  /** Heading label of the active section-scoped Compare target, if resolved. */
  compareSectionHeadingText: string | null
  /** The server's Anchor for one `since`, from a list reply that echoed it. Never part of `historyList`. */
  historyAnchor: HistoryAnchor | null
  /** A background `document:saved` re-list is in flight; its failure must not blank the sidebar. */
  silentListRefresh: boolean
  /** The loaded page is not the whole list. */
  historyHasMore: boolean
  historyNextBefore: number | null
  /** The cursor of the Show older request in flight. */
  pendingOlderBefore: number | null
  setHistoryList: (historyList: HistoryItem[]) => void
  setActiveHistory: (activeHistory: HistoryItem | null) => void
  setProfiles: (profiles: HistoryProfileMap) => void
  setClientAuthors: (clientAuthors: ClientAuthorBinding[]) => void
  setLoadingHistory: (loadingHistory: boolean) => void
  setEditor: (editor: Editor | null) => void
  setPendingWatchVersion: (version: number | null) => void
  setCompareMode: (compareMode: boolean) => void
  setCompareBaseItem: (item: HistoryItem | null) => void
  setPendingCompareVersion: (version: number | null) => void
  setPendingCompare: (pending: PendingCompare | null) => void
  clearPendingCompare: () => void
  setPendingCompareSince: (pending: PendingCompareSince | null) => void
  setPendingCompareSection: (section: PendingCompareSection | null) => void
  clearPendingCompareSection: () => void
  setCompareSince: (since: string | null) => void
  setCompareSectionTocId: (tocId: string | null) => void
  setReturnToHeadingChatTocId: (tocId: string | null) => void
  setCompareDiffState: (diff: CompareDiffState) => void
  setCompareActiveStepIndex: (index: number) => void
  resetCompareDiffState: () => void
  /** Atomically exits Compare and clears all 6 compare fields (including diff state) in one `set()`. */
  resetCompare: () => void
  setHistoryAnchor: (anchor: HistoryAnchor | null) => void
  setSilentListRefresh: (silent: boolean) => void
  setHistoryHasMore: (historyHasMore: boolean) => void
  setHistoryNextBefore: (historyNextBefore: number | null) => void
  setPendingOlderBefore: (pendingOlderBefore: number | null) => void
}

function clearCompareDiffFields(state: {
  compareSteps: CompareChangeStep[]
  compareActiveStepIndex: number
  compareCoarse: boolean
  compareSectionStatus: SectionCompareStatus | null
  compareSectionHeadingText: string | null
}): void {
  state.compareSteps = []
  state.compareActiveStepIndex = -1
  state.compareCoarse = false
  state.compareSectionStatus = null
  state.compareSectionHeadingText = null
}

function applyPendingCompare(
  state: {
    pendingCompare: PendingCompare | null
    pendingCompareSince: PendingCompareSince | null
    pendingCompareSection: PendingCompareSection | null
  },
  next: PendingCompare | null
): void {
  state.pendingCompare = next
  if (next === null) {
    state.pendingCompareSince = null
    state.pendingCompareSection = null
    return
  }
  if (next.kind === 'since') {
    state.pendingCompareSince = {
      documentId: next.documentId,
      since: next.since,
      origin: next.origin
    }
    state.pendingCompareSection = null
    return
  }
  state.pendingCompareSince = null
  state.pendingCompareSection = {
    documentId: next.documentId,
    tocId: next.tocId,
    since: next.since,
    ...(next.returnToHeadingChat !== undefined
      ? { returnToHeadingChat: next.returnToHeadingChat }
      : {})
  }
}

const history = immer<IHistoryStore>((set) => ({
  historyList: [],
  activeHistory: null,
  profiles: {},
  clientAuthors: [],
  loadingHistory: true,
  editor: null,
  pendingWatchVersion: null,
  compareMode: false,
  compareBaseItem: null,
  pendingCompareVersion: null,
  pendingCompare: null,
  pendingCompareSince: null,
  pendingCompareSection: null,
  compareSince: null,
  compareSectionTocId: null,
  returnToHeadingChatTocId: null,
  compareSteps: [],
  compareActiveStepIndex: -1,
  compareCoarse: false,
  compareSectionStatus: null,
  compareSectionHeadingText: null,
  historyAnchor: null,
  silentListRefresh: false,
  historyHasMore: false,
  historyNextBefore: null,
  pendingOlderBefore: null,
  setHistoryList: (historyList: HistoryItem[]) => {
    set((state) => {
      state.historyList = historyList
    })
  },

  setActiveHistory: (activeHistory: HistoryItem | null) => {
    set((state) => {
      state.activeHistory = activeHistory
    })
  },

  setProfiles: (profiles: HistoryProfileMap) => {
    set((state) => {
      state.profiles = profiles
    })
  },

  setClientAuthors: (clientAuthors: ClientAuthorBinding[]) => {
    set((state) => {
      state.clientAuthors = clientAuthors
    })
  },

  setLoadingHistory: (loadingHistory: boolean) => {
    set((state) => {
      state.loadingHistory = loadingHistory
    })
  },

  setEditor: (editor: Editor | null) => {
    set((state) => {
      // immer Draft rejects TipTap Editor's readonly schema graph.
      state.editor = editor as typeof state.editor
    })
  },

  setPendingWatchVersion: (version: number | null) => {
    set((state) => {
      state.pendingWatchVersion = version
    })
  },

  setCompareMode: (compareMode: boolean) => {
    set((state) => {
      state.compareMode = compareMode
    })
  },

  setCompareBaseItem: (compareBaseItem: HistoryItem | null) => {
    set((state) => {
      state.compareBaseItem = compareBaseItem
    })
  },

  setPendingCompareVersion: (version: number | null) => {
    set((state) => {
      state.pendingCompareVersion = version
    })
  },

  setPendingCompare: (pending: PendingCompare | null) => {
    set((state) => {
      applyPendingCompare(state, pending)
    })
  },

  clearPendingCompare: () => {
    set((state) => {
      applyPendingCompare(state, null)
    })
  },

  setPendingCompareSince: (pendingCompareSince: PendingCompareSince | null) => {
    set((state) => {
      if (pendingCompareSince === null) {
        if (state.pendingCompare?.kind === 'since') applyPendingCompare(state, null)
        return
      }
      applyPendingCompare(state, { kind: 'since', ...pendingCompareSince })
    })
  },

  setPendingCompareSection: (pendingCompareSection: PendingCompareSection | null) => {
    set((state) => {
      if (pendingCompareSection === null) {
        if (state.pendingCompare?.kind === 'section') applyPendingCompare(state, null)
        return
      }
      applyPendingCompare(state, { kind: 'section', ...pendingCompareSection })
    })
  },

  clearPendingCompareSection: () => {
    set((state) => {
      if (state.pendingCompare?.kind === 'section') applyPendingCompare(state, null)
    })
  },

  setCompareSince: (compareSince: string | null) => {
    set((state) => {
      state.compareSince = compareSince
    })
  },

  setCompareSectionTocId: (compareSectionTocId: string | null) => {
    set((state) => {
      state.compareSectionTocId = compareSectionTocId
    })
  },

  setReturnToHeadingChatTocId: (returnToHeadingChatTocId: string | null) => {
    set((state) => {
      state.returnToHeadingChatTocId = returnToHeadingChatTocId
    })
  },

  setCompareDiffState: (diff: CompareDiffState) => {
    set((state) => {
      state.compareSteps = diff.steps
      state.compareActiveStepIndex = diff.activeStepIndex
      state.compareCoarse = diff.coarse
      state.compareSectionStatus = diff.sectionStatus
      state.compareSectionHeadingText = diff.sectionHeadingText
    })
  },

  setCompareActiveStepIndex: (index: number) => {
    set((state) => {
      state.compareActiveStepIndex = index
    })
  },

  resetCompareDiffState: () => {
    set((state) => {
      clearCompareDiffFields(state)
    })
  },

  resetCompare: () => {
    set((state) => {
      state.compareMode = false
      state.compareBaseItem = null
      state.pendingCompareVersion = null
      state.compareSince = null
      state.compareSectionTocId = null
      clearCompareDiffFields(state)
    })
  },

  setHistoryAnchor: (historyAnchor: HistoryAnchor | null) => {
    set((state) => {
      state.historyAnchor = historyAnchor
    })
  },

  setSilentListRefresh: (silentListRefresh: boolean) => {
    set((state) => {
      state.silentListRefresh = silentListRefresh
    })
  },

  setHistoryHasMore: (historyHasMore: boolean) => {
    set((state) => {
      state.historyHasMore = historyHasMore
    })
  },

  setHistoryNextBefore: (historyNextBefore: number | null) => {
    set((state) => {
      state.historyNextBefore = historyNextBefore
    })
  },

  setPendingOlderBefore: (pendingOlderBefore: number | null) => {
    set((state) => {
      state.pendingOlderBefore = pendingOlderBefore
    })
  }
}))

export default history
