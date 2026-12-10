import * as toast from '@components/toast'
import { type HistorySessionState, useHistoryStore } from '@stores'
import type { Editor } from '@tiptap/react'
import type { HistoryItem } from '@types'
import { logger } from '@utils/logger'

import { cacheHistoryWatchItem, decodeHistorySnapshot } from '../historyDecodeCache'

const HISTORY_DECODE_FAILED_MESSAGE =
  'Could not display this version. Try another revision or reload the page.'

type ApplyResult = 'applied' | 'decode_failed' | 'no_editor'

const failedApplyItems = new WeakSet<HistoryItem>()

export function hasHistoryItemApplyFailed(item: HistoryItem): boolean {
  return failedApplyItems.has(item)
}

export function applyDecodedToEditor(
  editor: Editor | null,
  item: Pick<HistoryItem, 'data' | 'version'>
): ApplyResult {
  const decoded = decodeHistorySnapshot(item.version, item.data)
  if (!decoded) return 'decode_failed'
  if (!editor || editor.isDestroyed) return 'no_editor'
  try {
    editor.commands.setContent(decoded.doc)
    return 'applied'
  } catch {
    return 'decode_failed'
  }
}

export function applySnapshotToEditor(options: {
  editor: Editor | null
  item: HistoryItem
  logMessage: string
  cacheOnSuccess?: boolean
  statePatch?: Partial<HistorySessionState>
}): ApplyResult {
  const { editor, item, logMessage, cacheOnSuccess = false, statePatch } = options
  const result = applyDecodedToEditor(editor, item)

  if (result === 'decode_failed') {
    failedApplyItems.add(item)
    logger.error(logMessage)
    toast.Error(HISTORY_DECODE_FAILED_MESSAGE)
  } else if (cacheOnSuccess && item.data) {
    cacheHistoryWatchItem(item)
  }

  const applyPatch: Partial<HistorySessionState> | null =
    result === 'applied'
      ? { appliedVersion: item.version, loading: false }
      : result === 'decode_failed'
        ? { appliedVersion: null, loading: false }
        : null

  if (statePatch || applyPatch) {
    useHistoryStore.setState({ ...statePatch, ...applyPatch })
  }

  return result
}
