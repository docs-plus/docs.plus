import * as toast from '@components/toast'
import { getResolvedLastLeft, sectionChanges, useSectionChanges } from '@services/sectionChanges'
import {
  armCompareSince,
  cancelPendingCompareArm,
  type HistorySessionState,
  useHistoryStore
} from '@stores'
import type { HistoryItem } from '@types'
import type { ProviderStatelessPort } from '@utils/providerStatelessRouter'

import {
  normalizeToPlainHistoryHash,
  parseHistoryHash,
  readEffectiveHistoryVersion
} from '../historyShareUrl'
import { HISTORY_LIST_GAP_MS, sendHistoryListRequest } from '../historyStatelessWire'
import {
  type CompareBaseSince,
  compareBaseSinceMessage,
  pickCompareBaseSince
} from '../pickCompareBaseSince'
import { collectDescendantHeadingTocIds, lookupUniqueSectionRanges } from '../utils/sectionRanges'

export type EnterCompareOptions = {
  since?: string | null
  sectionTarget?: { documentId: string; tocId: string } | null
  returnToHeadingChat?: { documentId: string; tocId: string } | null
  resetCompare?: boolean
  clearPendingCompare?: boolean
  sectionScopePatch?: { inspectedEditVersion?: number | null }
}

type InitialFetchPlan = {
  documentId: string | undefined
  hadExplicitVersion: boolean
  pendingSince: string | null
  sectionFetch: { tocId: string; since: string | null; defer: boolean } | null
}

type SinceAnchorResolution =
  | { kind: 'pending' }
  | { kind: 'exhausted' }
  | { kind: 'invalid' }
  | { kind: 'ready'; picked: CompareBaseSince }

function getReadyVersions(
  state: HistorySessionState
): { active: HistoryItem; head: HistoryItem } | null {
  if (state.loading || state.silentListRefresh) return null
  if (state.pendingWatchVersion != null || state.compare.pendingBaseVersion != null) return null
  const head = state.list[0]
  if (!state.active || !head) return null
  return { active: state.active, head }
}

export function createPendingCompareResolver(deps: {
  statelessPort: ProviderStatelessPort
  isDisposed: () => boolean
  getDocumentId: () => string | undefined
  getLocationHash: () => string
  getLocationSearch: () => string
  readAuth: () => { isSignedIn: boolean; loading: boolean; memberId?: string }
  hasExplicitVersionOnMount: () => boolean
  hasManualNavigation: () => boolean
  hasStartedInitialFetch: () => boolean
  hasPendingTimelinePage1: () => boolean
  isTimelineDeferred: () => boolean
  getSettledTimelineSince: () => string | null
  refreshTimeline: (since: string | null) => void
  watch: (version: number, options?: { updateUrl?: boolean }) => void
  enterCompare: (version: number, options?: EnterCompareOptions) => boolean
}) {
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let sinceSends: { since: string; sends: number } | null = null
  let sectionAutoCompareDone = false
  let consumedHashKey: string | null = null
  let promptedSignInHash: string | null = null
  let sectionLookupKey: string | null = null
  let sectionLookupToken = 0
  let syncingPendingCompare = false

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

  const clearSectionLookup = (): void => {
    sectionLookupKey = null
    sectionLookupToken += 1
  }

  const onSectionScopeCleared = (): void => {
    clearSectionLookup()
    sectionAutoCompareDone = false
  }

  const refreshSectionTimeline = (since: string | null): void => {
    if (deps.isDisposed() || !deps.hasStartedInitialFetch()) return
    // Always flush a deferred page-1 cold-reload send; gate `since`-upgrade re-fetches of an
    // already-sent timeline on explicit-version / manual-navigation flags.
    if (
      !deps.isTimelineDeferred() &&
      (deps.hasExplicitVersionOnMount() || deps.hasManualNavigation())
    ) {
      return
    }
    deps.refreshTimeline(since)
  }

  const resolveSinceAnchor = (
    state: HistorySessionState,
    activeSince: string
  ): SinceAnchorResolution => {
    const sinceAt = Date.parse(activeSince)
    if (!Number.isFinite(sinceAt)) {
      clearTimer()
      return { kind: 'invalid' }
    }
    if (sinceSends && sinceSends.since !== activeSince) {
      reset()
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
        return { kind: 'exhausted' }
      }
      if (retryTimer == null) {
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (deps.isDisposed()) return
          if (useHistoryStore.getState().pendingCompare?.since !== activeSince) return
          sinceSends = { since: activeSince, sends: sends + 1 }
          useHistoryStore.setState({ silentListRefresh: true })
          sendHistoryListRequest(deps.statelessPort, deps.getDocumentId(), { since: activeSince })
        }, HISTORY_LIST_GAP_MS)
      }
      return { kind: 'pending' }
    }

    clearTimer()
    const picked = pickCompareBaseSince(
      matchedAnchor ? [...state.list, matchedAnchor] : state.list,
      activeSince
    )
    return { kind: 'ready', picked }
  }

  // Section-timeline coordination: wait while `idle`/`loading` (never fall through to whole-doc
  // fallback before `section-timeline` runs), then apply 3-tier `suggestedCompare`, descendant
  // sub-heading `since` auto-compare, or off-page-resilient `degraded` anchor fallback.
  const resolveSectionScope = (
    state: HistorySessionState,
    tocId: string,
    documentId: string | undefined
  ): void => {
    const { pendingCompare, sectionScope } = state
    const pendingSection =
      pendingCompare?.kind === 'section' && pendingCompare.tocId === tocId ? pendingCompare : null

    if (
      sectionScope.timelineStatus === 'idle' ||
      sectionScope.timelineStatus === 'loading' ||
      deps.hasPendingTimelinePage1()
    ) {
      return
    }

    if (deps.hasManualNavigation() || sectionAutoCompareDone) {
      if (pendingSection) useHistoryStore.setState({ pendingCompare: null })
      return
    }

    if (pendingSection) {
      // Wait for `hydratePendingSectionLastLeft` to resolve `lastLeft` (or drop `pendingCompare`).
      if (pendingSection.since === null) return
      // Wait for the `since`-upgrade page-1 `section-timeline` reply when initial fetch ran without `since`.
      if (
        sectionScope.timelineStatus === 'ready' &&
        deps.hasStartedInitialFetch() &&
        pendingSection.since !== deps.getSettledTimelineSince()
      ) {
        return
      }
    }

    const ready = getReadyVersions(state)
    if (!ready) return
    const { active, head } = ready

    const resolvedDocId = pendingSection?.documentId ?? sectionScope.documentId ?? documentId
    const returnToHeadingChat = pendingSection?.returnToHeadingChat
      ? { documentId: pendingSection.documentId, tocId: pendingSection.tocId }
      : state.returnToHeadingChat

    const enterSectionCompare = (
      baseVersion: number,
      options: { since: string | null; inspectedEditVersion: number | null }
    ): void => {
      if (active.version !== head.version) {
        normalizeToPlainHistoryHash({ stripSection: false })
        deps.watch(head.version, { updateUrl: false })
        return
      }
      sectionAutoCompareDone = true
      normalizeToPlainHistoryHash({ stripSection: false })
      deps.enterCompare(baseVersion, {
        resetCompare: true,
        clearPendingCompare: true,
        since: options.since,
        sectionTarget: resolvedDocId ? { documentId: resolvedDocId, tocId } : undefined,
        returnToHeadingChat,
        sectionScopePatch: { inspectedEditVersion: options.inspectedEditVersion }
      })
    }

    let shouldTrySinceAnchor = Boolean(
      pendingSection?.since && Number.isFinite(Date.parse(pendingSection.since))
    )

    if (sectionScope.timelineStatus === 'ready') {
      const suggested = sectionScope.suggestedCompare

      if (
        suggested?.reason === 'since-changed' &&
        suggested.baseVersion != null &&
        suggested.baseVersion !== head.version
      ) {
        enterSectionCompare(suggested.baseVersion, {
          since: pendingSection?.since ?? deps.getSettledTimelineSince(),
          inspectedEditVersion: null
        })
        return
      }

      if (
        suggested?.reason === 'last-section-edit' &&
        suggested.baseVersion != null &&
        suggested.baseVersion !== head.version
      ) {
        enterSectionCompare(suggested.baseVersion, {
          since: null,
          inspectedEditVersion:
            suggested.lastEditVersion ?? sectionScope.timelineEntries[0]?.version ?? null
        })
        return
      }

      // Tier 3 (`reason === 'none'`): returning users with a valid `since` prefer their
      // `Last left` anchor when tracking is incomplete or a descendant sub-heading changed.
      if (shouldTrySinceAnchor && sectionScope.coverage === 'complete') {
        const editor = state.editor
        if (editor && !editor.isDestroyed && state.appliedVersion !== active.version) return
        const doc = editor && !editor.isDestroyed ? editor.state?.doc : undefined
        shouldTrySinceAnchor = false
        if (doc) {
          const lookup = lookupUniqueSectionRanges(doc, tocId)
          if (lookup.status === 'found' && lookup.ranges.hasSubheadings) {
            const descendantIds = collectDescendantHeadingTocIds(doc, lookup.ranges)
            const changedTocIds = useSectionChanges.getState().changedTocIds
            shouldTrySinceAnchor = descendantIds.some((id) => changedTocIds.has(id))
          }
        }
      }
    }

    if (shouldTrySinceAnchor && pendingSection?.since) {
      const anchorRes = resolveSinceAnchor(state, pendingSection.since)
      if (anchorRes.kind === 'pending') return
      if (
        anchorRes.kind === 'ready' &&
        anchorRes.picked.kind === 'base' &&
        anchorRes.picked.item.version < head.version
      ) {
        enterSectionCompare(anchorRes.picked.item.version, {
          since: pendingSection.since,
          inspectedEditVersion: null
        })
        return
      }
    }

    // Always activate Compare on multi-version documents (A = previous snapshot, B = Head)
    // so the reader can immediately see diffs and click any snapshot in All versions.
    const previousVersion = state.list[1]
    if (previousVersion && previousVersion.version !== head.version) {
      enterSectionCompare(previousVersion.version, {
        since: null,
        inspectedEditVersion: null
      })
      return
    }

    // 1-version document: stay cleanly scrolled & framed at Head with Compare OFF and zero toast.
    sectionAutoCompareDone = true
    if (pendingSection || returnToHeadingChat !== state.returnToHeadingChat) {
      useHistoryStore.setState({ pendingCompare: null, returnToHeadingChat })
    }
  }

  const resolve = (): void => {
    if (deps.isDisposed()) return
    const documentId = deps.getDocumentId()
    const state = useHistoryStore.getState()
    const { pendingCompare, sectionScope } = state

    if (documentId && pendingCompare && pendingCompare.documentId !== documentId) {
      reset()
      useHistoryStore.setState({ pendingCompare: null })
      return
    }

    const hasExplicitVersion =
      deps.hasExplicitVersionOnMount() ||
      readEffectiveHistoryVersion(deps.getLocationHash(), deps.getLocationSearch()) != null

    // Strict URL precedence: an explicit `#history?...&version=<n>` (or un-adopted `?version=<n>`)
    // link must open that exact version cleanly in section scope without jumping to head or auto-comparing.
    if (hasExplicitVersion && (pendingCompare?.kind === 'section' || sectionScope.tocId != null)) {
      reset()
      sectionAutoCompareDone = true
      if (pendingCompare?.kind === 'section') {
        useHistoryStore.setState({ pendingCompare: null })
      }
      return
    }

    if (sectionScope.tocId != null && pendingCompare?.kind !== 'since') {
      resolveSectionScope(state, sectionScope.tocId, documentId)
      return
    }

    if (pendingCompare?.kind !== 'since') {
      reset()
      return
    }

    const ready = getReadyVersions(state)
    if (!ready) return
    const { active, head } = ready

    const activeSince = pendingCompare.since
    const anchorRes = resolveSinceAnchor(state, activeSince)
    if (anchorRes.kind === 'pending') return
    if (anchorRes.kind === 'invalid' || anchorRes.kind === 'exhausted') {
      useHistoryStore.setState({ pendingCompare: null })
      return
    }

    const { picked } = anchorRes
    if (picked.kind !== 'base') {
      useHistoryStore.setState({ pendingCompare: null })
      const message = compareBaseSinceMessage(picked)
      if (message) toast.Info(message)
      return
    }

    if (active.version !== head.version) {
      normalizeToPlainHistoryHash({ stripSection: true })
      deps.watch(head.version, { updateUrl: false })
      return
    }

    if (
      state.compare.active &&
      state.compare.baseItem?.version === picked.item.version &&
      state.sectionScope.tocId === null
    ) {
      useHistoryStore.setState((s) => ({
        pendingCompare: null,
        compare: { ...s.compare, since: activeSince }
      }))
      normalizeToPlainHistoryHash({ stripSection: true })
      return
    }

    normalizeToPlainHistoryHash({ stripSection: true })
    deps.enterCompare(picked.item.version, {
      resetCompare: true,
      clearPendingCompare: true,
      since: activeSince,
      sectionTarget: null,
      returnToHeadingChat: null
    })
  }

  // Consume `#history?compare=since` deep links into unified `pendingCompare`.
  const intakeHash = (): void => {
    if (deps.isDisposed()) return
    const rawHash = deps.getLocationHash()
    const historyHash = parseHistoryHash(rawHash)
    if (!historyHash.isHistory || !historyHash.compareSince) {
      consumedHashKey = null
      promptedSignInHash = null
      return
    }
    const documentId = deps.getDocumentId()
    if (!documentId) return

    const { memberId, loading: authLoading } = deps.readAuth()
    if (!historyHash.since && !memberId) {
      if (authLoading) return
      if (promptedSignInHash === rawHash) return
      promptedSignInHash = rawHash
      const pathname = typeof window !== 'undefined' ? window.location.pathname : ''
      const returnTo = `${pathname}${deps.getLocationSearch()}${rawHash}`
      void import('@utils/openInlineSignInDialog').then((m) => {
        if (!deps.isDisposed()) m.openInlineSignInDialog({ returnTo })
      })
      return
    }

    const key = `${documentId}:${historyHash.since ?? 'last-left'}:${memberId ?? 'anon'}`
    if (consumedHashKey === key) return
    consumedHashKey = key

    const current = useHistoryStore.getState()
    const existing = current.pendingCompare
    const needsArm =
      existing?.kind !== 'since' ||
      existing.documentId !== documentId ||
      current.sectionScope.tocId != null ||
      (historyHash.since != null && existing.since !== historyHash.since)

    if (needsArm) {
      void armCompareSince({
        documentId,
        memberId,
        baselineAt: historyHash.since,
        origin: 'url'
      }).then(() => {
        if (!deps.isDisposed()) resolve()
      })
    }
    normalizeToPlainHistoryHash({ stripSection: true })
  }

  const hydratePendingSectionLastLeft = (): void => {
    if (deps.isDisposed()) return
    const pendingCompare = useHistoryStore.getState().pendingCompare
    const pendingSection = pendingCompare?.kind === 'section' ? pendingCompare : null
    if (!pendingSection) {
      clearSectionLookup()
      return
    }
    if (readEffectiveHistoryVersion(deps.getLocationHash(), deps.getLocationSearch()) != null) {
      clearSectionLookup()
      useHistoryStore.setState({ pendingCompare: null })
      return
    }
    const documentId = deps.getDocumentId()
    if (!documentId) return
    if (pendingSection.documentId !== documentId) {
      clearSectionLookup()
      useHistoryStore.setState({ pendingCompare: null })
      return
    }
    if (pendingSection.since != null) {
      clearSectionLookup()
      refreshSectionTimeline(pendingSection.since)
      return
    }
    const { memberId, loading: authLoading } = deps.readAuth()
    if (!memberId) {
      clearSectionLookup()
      if (!authLoading) {
        refreshSectionTimeline(null)
        useHistoryStore.setState({ pendingCompare: null })
      }
      return
    }

    const lookupKey = `${documentId}:${pendingSection.tocId}:${memberId}`
    if (sectionLookupKey === lookupKey) return
    sectionLookupKey = lookupKey
    const token = ++sectionLookupToken

    void sectionChanges.resolveLastLeft(documentId, memberId).then(({ lastLeft, error }) => {
      if (deps.isDisposed() || token !== sectionLookupToken) return
      sectionLookupKey = null
      const current = useHistoryStore.getState().pendingCompare
      if (
        current?.kind !== 'section' ||
        current.documentId !== documentId ||
        current.tocId !== pendingSection.tocId
      ) {
        return
      }
      // Missing/errored `Last left` only drops the pending compare — `sectionScope` stays active
      // with no dead-end toast, and any deferred cold-reload timeline sends cleanly without `since`.
      if (error || !lastLeft) {
        refreshSectionTimeline(null)
        useHistoryStore.setState({ pendingCompare: null })
        resolve()
        return
      }
      // Send page-1 `section-timeline` with the resolved `since` BEFORE updating store so
      // `pendingCompareResolver` sees `pendingTimelinePage1` active and waits for the `since`-aware reply.
      refreshSectionTimeline(lastLeft)
      useHistoryStore.setState({ pendingCompare: { ...current, since: lastLeft } })
      resolve()
    })
  }

  const sync = (): void => {
    if (deps.isDisposed() || syncingPendingCompare) return
    syncingPendingCompare = true
    try {
      intakeHash()
      hydratePendingSectionLastLeft()
      resolve()
    } finally {
      syncingPendingCompare = false
    }
  }

  const planInitialFetch = (): InitialFetchPlan => {
    intakeHash()
    const documentId = deps.getDocumentId()
    const state = useHistoryStore.getState()
    const rawHash = deps.getLocationHash()
    const rawSearch = deps.getLocationSearch()
    const hashParsed = parseHistoryHash(rawHash)
    const effectiveVersion = readEffectiveHistoryVersion(rawHash, rawSearch, hashParsed)
    sectionAutoCompareDone = false

    const sectionTocId = state.sectionScope.tocId
    const matchingPendingSection =
      sectionTocId &&
      state.pendingCompare?.kind === 'section' &&
      state.pendingCompare.tocId === sectionTocId
        ? state.pendingCompare
        : null
    const timelineSince =
      sectionTocId && effectiveVersion == null
        ? matchingPendingSection?.since || getResolvedLastLeft(documentId)
        : null

    const pendingSince =
      state.pendingCompare &&
      state.pendingCompare.documentId === documentId &&
      !(state.pendingCompare.kind === 'section' && effectiveVersion != null)
        ? (state.pendingCompare.since ?? timelineSince)
        : (hashParsed.since ?? timelineSince)

    const auth = sectionTocId ? deps.readAuth() : null
    const awaitingColdReloadSince = Boolean(
      sectionTocId &&
      effectiveVersion == null &&
      matchingPendingSection?.since === null &&
      timelineSince === null &&
      (auth?.isSignedIn || auth?.loading)
    )

    return {
      documentId,
      hadExplicitVersion: effectiveVersion != null,
      pendingSince,
      sectionFetch: sectionTocId
        ? { tocId: sectionTocId, since: timelineSince, defer: awaitingColdReloadSince }
        : null
    }
  }

  const dispose = (): void => {
    consumedHashKey = null
    promptedSignInHash = null
    clearSectionLookup()
    syncingPendingCompare = false
    reset()
    cancelPendingCompareArm()
  }

  return {
    hydratePendingSectionLastLeft,
    sync,
    planInitialFetch,
    resolve,
    cancel: clearTimer,
    onSectionScopeCleared,
    dispose
  }
}
