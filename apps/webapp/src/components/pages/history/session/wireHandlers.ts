import * as toast from '@components/toast'
import { INITIAL_HISTORY_COMPARE, useHistoryStore } from '@stores'
import type { HistoryItem, VersionFailureReason } from '@types'
import { logger } from '@utils/logger'

import {
  clearHistoryHash,
  normalizeToPlainHistoryHash,
  parseHistoryHash,
  pickHistoryListItem,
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
import {
  applyDecodedToEditor,
  HISTORY_DECODE_FAILED_MESSAGE,
  mergeHistoryListReply
} from './listMerge'

export { applyDecodedToEditor, HISTORY_DECODE_FAILED_MESSAGE, mergeHistoryListReply }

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
  isDeepLinkWalk: (list: readonly HistoryItem[]) => boolean
  hasDeepLinkRetried: () => boolean
  setDeepLinkRetried: (retried: boolean) => void
  cancelDeepLinkWalk: () => void
  pageTowardDeepLink: () => void
  clearRestoreTimer: () => void
  requestSilentListRefresh: () => void
  watch: (version: number, options?: { updateUrl?: boolean }) => void
  openListTarget: (list: readonly HistoryItem[]) => void
  openResolvedTarget: (list: readonly HistoryItem[]) => void
}

export function createHistoryWireHandlers(deps: HistoryWireHandlerDeps) {
  const clearEmptyHistory = (notify: () => void): void => {
    useHistoryStore.setState({
      pendingWatchVersion: null,
      list: [],
      active: null,
      loading: false
    })
    notify()
    normalizeToPlainHistoryHash()
  }

  const applySnapshot = (item: HistoryItem, logMessage: string): void => {
    const state = useHistoryStore.getState()
    const sameAsCompareA = state.compare.active && state.compare.baseItem?.version === item.version
    const result = applyDecodedToEditor(state.editor, item)

    if (result === 'decode_failed') {
      logger.error(logMessage)
      toast.Error(HISTORY_DECODE_FAILED_MESSAGE)
    }

    useHistoryStore.setState({
      active: item,
      pendingWatchVersion: null,
      ...(sameAsCompareA ? { compare: INITIAL_HISTORY_COMPARE } : {}),
      ...(result !== 'no_editor' ? { loading: false } : {})
    })
  }

  const recoverAfterWatchFailure = (failedVersion: number | null): void => {
    const list = useHistoryStore.getState().list
    const head = list[0]
    if (!head) {
      useHistoryStore.setState({ pendingWatchVersion: null, loading: false })
      return
    }

    const sidebarItem = pickHistoryListItem(list, failedVersion) ?? head
    const shouldEvict =
      sidebarItem.data == null && failedVersion != null && sidebarItem.version === failedVersion

    let nextList: HistoryItem[] | null = null
    let target: HistoryItem | undefined = sidebarItem

    if (shouldEvict) {
      nextList = list.filter((item) => item.version !== failedVersion)
      toast.Error("That version isn't available anymore")
      target = nextList[0]
      if (!target) {
        useHistoryStore.setState({
          list: nextList,
          active: null,
          pendingWatchVersion: null,
          loading: false
        })
        normalizeToPlainHistoryHash()
        return
      }
    }

    if (target.data != null) {
      if (nextList) useHistoryStore.setState({ list: nextList })
      applySnapshot(
        target,
        shouldEvict
          ? 'History: could not decode fallback row after eviction'
          : 'History: could not decode list row after watch failed'
      )
      return
    }

    useHistoryStore.setState({ ...(nextList ? { list: nextList } : {}), active: target })
    deps.watch(target.version, { updateUrl: false })
  }

  const handleHistoryFailed = (payload: HistoryFailedResponsePayload): void => {
    const failedType = payload.type
    const state = useHistoryStore.getState()
    const failedVersion = state.pendingWatchVersion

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
        const watchRefused = state.pendingWatchVersion != null
        const dropEmptyCompare = state.compare.active && state.compare.baseItem == null
        useHistoryStore.setState((s) => ({
          pendingWatchVersion: null,
          loading: false,
          compare: dropEmptyCompare
            ? INITIAL_HISTORY_COMPARE
            : { ...s.compare, pendingBaseVersion: null }
        }))
        if (
          watchRefused &&
          state.active &&
          parseHistoryHash(deps.getLocationHash()).version != null
        ) {
          replaceHistoryHashVersion(state.active.version)
        }
        toast.Info('Too many versions opened at once. Wait a moment and try again.')
        return
      }

      if (payload.version != null && payload.version === state.compare.pendingBaseVersion) {
        const wasSection = state.compare.sectionTocId != null
        useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
        toast.Error(
          wasSection ? 'Could not load the changes for this section.' : "Can't compare this version"
        )
        return
      }

      if (payload.version != null && payload.version !== failedVersion) return
      toast.Error('Could not open this version. Try another or go back to the editor.')
      recoverAfterWatchFailure(failedVersion)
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
        if (deps.isDeepLinkWalk(state.list)) {
          if (payload.reason === 'rate-limited' && !deps.hasDeepLinkRetried()) {
            deps.setDeepLinkRetried(true)
            deps.pageTowardDeepLink()
          } else {
            deps.openResolvedTarget(state.list)
          }
          return
        }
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

    const walking = deps.isDeepLinkWalk(state.list)
    const merged = mergeHistoryListReply(state, raw, payload.since)
    if (merged.kind === 'ignore') return

    if (merged.kind === 'older') {
      useHistoryStore.setState({
        list: merged.list,
        profiles: merged.profiles,
        pagination: merged.pagination
      })
      if (walking) {
        deps.setDeepLinkRetried(false)
        deps.openListTarget(merged.list)
      }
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
    deps.cancelDeepLinkWalk()
    deps.openListTarget(merged.list)
  }

  const handleHistoryWatch = (payload: HistoryWatchResponsePayload): void => {
    const response = payload.response ?? null
    const state = useHistoryStore.getState()
    const pending = state.pendingWatchVersion
    const pendingCompare = state.compare.pendingBaseVersion

    // Compare's A side rides the same watch channel, so claim it before B.
    if (response != null && pendingCompare != null && pendingCompare === response.version) {
      useHistoryStore.setState((s) => ({
        compare: { ...s.compare, pendingBaseVersion: null, baseItem: response }
      }))
      return
    }

    if (response == null) {
      if (payload.version != null && payload.version === pendingCompare) {
        const wasSection = state.compare.sectionTocId != null
        useHistoryStore.setState({ compare: INITIAL_HISTORY_COMPARE })
        toast.Error(
          wasSection
            ? 'Could not load the changes for this section.'
            : 'Could not load the version to compare against.'
        )
        return
      }
      if (payload.version != null && payload.version !== pending) return
      recoverAfterWatchFailure(pending)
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
