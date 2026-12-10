import * as toast from '@components/toast'
import { type HistorySessionState, INITIAL_HISTORY_COMPARE, useHistoryStore } from '@stores'
import type { HistoryItem, VersionFailureReason } from '@types'

import {
  cacheHistoryWatchItem,
  decodeHistorySnapshot,
  evictHistoryDecodeCacheEntry
} from '../historyDecodeCache'
import {
  clearHistoryHash,
  normalizeToPlainHistoryHash,
  parseHistoryHash,
  replaceHistoryHashVersion
} from '../historyShareUrl'
import {
  HISTORY_ERROR,
  HISTORY_SAVED_MSG,
  type HistoryFailedResponsePayload,
  type HistoryListResponsePayload,
  type HistoryRevertResponsePayload,
  type HistoryWatchResponsePayload,
  parseHistoryStatelessPayload
} from '../historyStatelessWire'
import type { HistoryDeepLinkWalker } from './deepLinkWalker'
import { mergeHistoryListReply } from './listMerge'
import { applySnapshotToEditor } from './snapshotApply'

const REVERT_FAILURE_MESSAGE: Record<VersionFailureReason, string> = {
  unauthorized: 'Sign in to restore a version.',
  'read-only': 'This document is read-only. You cannot restore a version.',
  'not-found':
    'This version is no longer available, so we removed it from the list. Nothing changed.',
  'invalid-content': 'This version cannot be read, so it cannot be restored. Try another version.',
  'persist-failed':
    'We could not confirm the restore. Go back to the editor and check the document before you try again.',
  'draft-document': 'This document has not been saved yet, so there is nothing to restore.',
  'rate-limited':
    'A restore just ran in this document. Yours did not run. Wait a few seconds, check the document, then try again if you still need to.'
}

export interface HistoryWireHandlerDeps {
  isDisposed: () => boolean
  getDocumentId: () => string | undefined
  getLocationHash: () => string
  deepLinkWalker: HistoryDeepLinkWalker
  clearRestoreTimer: () => void
  requestSilentListRefresh: () => void
  watch: (
    version: number,
    options?: {
      updateUrl?: boolean
      extraPatch?: (s: HistorySessionState) => Partial<HistorySessionState>
    }
  ) => void
}

export function createHistoryWireHandlers(deps: HistoryWireHandlerDeps) {
  const clearEmptyHistory = (
    notify?: () => void,
    extraPatch?: Partial<HistorySessionState>
  ): void => {
    useHistoryStore.setState({
      pendingWatchVersion: null,
      list: [],
      active: null,
      appliedVersion: null,
      loading: false,
      ...extraPatch
    })
    notify?.()
    normalizeToPlainHistoryHash()
  }

  const failPendingCompareBase = (state: HistorySessionState, wholeDocMessage: string): void => {
    useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
    toast.Error(
      state.sectionScope.tocId != null
        ? 'Could not load the changes for this section.'
        : wholeDocMessage
    )
  }

  const applySnapshot = (
    item: HistoryItem,
    logMessage: string,
    extraPatch?: Partial<HistorySessionState>
  ): void => {
    const state = useHistoryStore.getState()
    const sameAsCompareA =
      state.compare.active &&
      (state.compare.baseItem?.version === item.version ||
        state.compare.pendingBaseVersion === item.version)
    applySnapshotToEditor({
      editor: state.editor,
      item,
      logMessage,
      cacheOnSuccess: true,
      statePatch: {
        active: item,
        pendingWatchVersion: null,
        ...(sameAsCompareA ? { compare: INITIAL_HISTORY_COMPARE } : {}),
        ...extraPatch
      }
    })
  }

  const handleWatchSlotMiss = (
    state: HistorySessionState,
    echoedVersion: number | undefined,
    compareErrorMessage: string,
    watchErrorMessage?: string
  ): void => {
    if (echoedVersion != null && echoedVersion === state.compare.pendingBaseVersion) {
      failPendingCompareBase(state, compareErrorMessage)
      return
    }
    const pending = state.pendingWatchVersion
    if (pending == null || (echoedVersion != null && echoedVersion !== pending)) return
    if (watchErrorMessage) toast.Error(watchErrorMessage)
    recoverAfterWatchFailure(pending)
  }

  const recoverAfterWatchFailure = (failedVersion: number | null): void => {
    const state = useHistoryStore.getState()
    const list = state.list
    const wasInspectedFailed =
      failedVersion != null && state.sectionScope.inspectedEditVersion === failedVersion
    const hashHasFailedVersion =
      failedVersion != null && parseHistoryHash(deps.getLocationHash()).version === failedVersion
    const syncRecoveryUrl = wasInspectedFailed || hashHasFailedVersion
    const makeInspectReset = (s: HistorySessionState): Partial<HistorySessionState> =>
      wasInspectedFailed
        ? {
            compare: INITIAL_HISTORY_COMPARE,
            sectionScope: { ...s.sectionScope, inspectedEditVersion: null }
          }
        : {}

    const head = list[0]
    if (!head) {
      useHistoryStore.setState((s) => ({
        pendingWatchVersion: null,
        loading: false,
        ...makeInspectReset(s)
      }))
      return
    }

    const sidebarItem =
      (failedVersion != null ? list.find((item) => item.version === failedVersion) : undefined) ??
      head
    const shouldEvict =
      sidebarItem.data == null && failedVersion != null && sidebarItem.version === failedVersion

    let nextList: HistoryItem[] | null = null
    let target: HistoryItem | undefined = sidebarItem

    if (shouldEvict) {
      nextList = list.filter((item) => item.version !== failedVersion)
      toast.Error("That version isn't available anymore")
      target = nextList[0]
      if (!target) {
        clearEmptyHistory(undefined, makeInspectReset(state))
        return
      }
    }

    const recoveryPatch = (s: HistorySessionState): Partial<HistorySessionState> => ({
      ...(nextList ? { list: nextList } : {}),
      ...makeInspectReset(s)
    })

    if (target.data != null) {
      if (syncRecoveryUrl) replaceHistoryHashVersion(target.version)
      applySnapshot(
        target,
        shouldEvict
          ? 'History: could not decode fallback row after eviction'
          : 'History: could not decode list row after watch failed',
        recoveryPatch(state)
      )
      return
    }

    deps.watch(target.version, {
      updateUrl: syncRecoveryUrl,
      extraPatch: (s) => ({ ...recoveryPatch(s), active: target })
    })
  }

  const handleHistoryFailed = (payload: HistoryFailedResponsePayload): void => {
    const failedType = payload.type
    const state = useHistoryStore.getState()

    if (failedType === 'history.revert') {
      deps.clearRestoreTimer()
      const reason = payload.reason
      toast.Error(
        (reason && REVERT_FAILURE_MESSAGE[reason]) ??
          'Could not restore this version. Nothing changed. Try again.'
      )
      useHistoryStore.setState({ restoring: false, loading: false })
      return
    }

    if (failedType === 'history.watch') {
      if (payload.reason === 'rate-limited') {
        const refusedB =
          state.pendingWatchVersion != null &&
          (payload.version == null || payload.version === state.pendingWatchVersion)
        const refusedA =
          state.compare.pendingBaseVersion != null &&
          (payload.version == null || payload.version === state.compare.pendingBaseVersion)
        if (!refusedB && !refusedA) return

        const dropInspectCompare =
          refusedB &&
          state.sectionScope.inspectedEditVersion != null &&
          state.sectionScope.inspectedEditVersion === state.pendingWatchVersion
        const dropSameAsActiveCompare =
          refusedB &&
          state.compare.active &&
          state.active != null &&
          (state.compare.baseItem?.version === state.active.version ||
            state.compare.pendingBaseVersion === state.active.version)
        const dropEmptyCompare = refusedA && state.compare.active && state.compare.baseItem == null

        useHistoryStore.setState((s) => ({
          ...(refusedB ? { pendingWatchVersion: null, loading: false } : {}),
          pendingCompare: null,
          ...(dropInspectCompare || dropSameAsActiveCompare || dropEmptyCompare
            ? { compare: INITIAL_HISTORY_COMPARE }
            : refusedA
              ? { compare: { ...s.compare, pendingBaseVersion: null } }
              : {}),
          ...(dropInspectCompare
            ? { sectionScope: { ...s.sectionScope, inspectedEditVersion: null } }
            : {})
        }))
        if (refusedB && state.active && parseHistoryHash(deps.getLocationHash()).version != null) {
          replaceHistoryHashVersion(state.active.version)
        }
        toast.Info('Too many versions opened at once. Wait a moment and try again.')
        return
      }

      handleWatchSlotMiss(
        state,
        payload.version,
        "Can't compare this version",
        'Could not open this version. Try another or go back to the editor.'
      )
      return
    }

    if (failedType === 'history.list') {
      if (payload.beforeVersion == null && state.silentListRefresh) {
        useHistoryStore.setState({ silentListRefresh: false })
        return
      }

      if (state.list.length > 0) {
        if (payload.beforeVersion === state.pagination.pendingOlderBefore) {
          useHistoryStore.setState((s) => ({
            pagination: { ...s.pagination, pendingOlderBefore: null }
          }))
        }
        if (deps.deepLinkWalker.onListFailure(state.list, payload.reason)) return
        if (payload.reason !== 'rate-limited') toast.Error('Could not load older versions.')
        return
      }

      clearEmptyHistory(() => toast.Error('Could not load version history.'))
      return
    }

    toast.Error('Something went wrong loading history.')
    useHistoryStore.setState({ pendingWatchVersion: null, loading: false })
  }

  const handleHistoryRevert = (payload: HistoryRevertResponsePayload): void => {
    deps.clearRestoreTimer()
    const ack = payload.response ?? null
    useHistoryStore.setState({ restoring: false, loading: false })
    clearHistoryHash()
    toast.Success(
      ack
        ? 'Restored. Your document from before is in this list, marked "Pre-restore".'
        : 'Restored. Your document from before is saved in this list.',
      { duration: 8000 }
    )
  }

  const handleHistoryList = (payload: HistoryListResponsePayload): void => {
    const raw = payload.response
    const state = useHistoryStore.getState()
    const silent = state.silentListRefresh

    if (raw == null) {
      if (silent) {
        useHistoryStore.setState({ silentListRefresh: false })
        return
      }
      clearEmptyHistory(() => toast.Error('Could not load version history.'))
      return
    }

    const walking = deps.deepLinkWalker.isWalking(state.list)
    const merged = mergeHistoryListReply(state, raw, payload.since)
    if (merged.kind === 'ignore') return

    if (merged.kind === 'older') {
      useHistoryStore.setState({
        list: merged.list,
        profiles: merged.profiles,
        pagination: merged.pagination
      })
      if (walking) deps.deepLinkWalker.onOlderPageArrived(merged.list)
      return
    }

    if (merged.list.length === 0) {
      if (silent) {
        useHistoryStore.setState({ silentListRefresh: false })
        return
      }
      clearEmptyHistory(() => toast.Info('No saved versions for this document yet.'))
      return
    }

    useHistoryStore.setState({
      list: merged.list,
      profiles: merged.profiles,
      clientAuthors: merged.clientAuthors,
      anchor: merged.anchor,
      pagination: merged.pagination,
      silentListRefresh: false
    })

    if (silent || state.pendingWatchVersion != null) return
    deps.deepLinkWalker.cancel()
    deps.deepLinkWalker.openListTarget(merged.list)
  }

  const handleHistoryWatch = (payload: HistoryWatchResponsePayload): void => {
    const response = payload.response ?? null
    const state = useHistoryStore.getState()
    const pending = state.pendingWatchVersion
    const pendingCompare = state.compare.pendingBaseVersion

    // Compare's A side rides the same watch channel, so claim it before B.
    if (response != null && pendingCompare != null && pendingCompare === response.version) {
      if (!response.data || !decodeHistorySnapshot(response.version, response.data)) {
        evictHistoryDecodeCacheEntry(response.version)
        failPendingCompareBase(state, "Can't compare this version")
        return
      }
      cacheHistoryWatchItem(response)
      useHistoryStore.setState((s) => ({
        compare: { ...s.compare, pendingBaseVersion: null, baseItem: response }
      }))
      return
    }

    if (response == null) {
      handleWatchSlotMiss(state, payload.version, 'Could not load the version to compare against.')
      return
    }

    if (pending !== response.version) return
    applySnapshot(response, `History: could not decode version payload v${response.version}`)
  }

  const handleMessage = (data: Record<string, unknown>): void => {
    if (deps.isDisposed()) return
    const payload = parseHistoryStatelessPayload(data)
    if (!payload) return

    if (payload.msg === HISTORY_SAVED_MSG) {
      const head = useHistoryStore.getState().list[0]
      if (
        payload.documentId === deps.getDocumentId() &&
        (payload.version == null || head == null || payload.version > head.version)
      ) {
        deps.requestSilentListRefresh()
      }
      return
    }

    if (payload.error === HISTORY_ERROR) {
      handleHistoryFailed(payload)
      return
    }

    if (payload.type === 'history.list') {
      handleHistoryList(payload)
      return
    }

    if (payload.type === 'history.watch') {
      handleHistoryWatch(payload)
      return
    }

    handleHistoryRevert(payload)
  }

  return { handleMessage }
}
