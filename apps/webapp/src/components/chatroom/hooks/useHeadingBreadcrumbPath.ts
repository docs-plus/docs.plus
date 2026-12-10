import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import {
  type ChatWindowBreadcrumb,
  DOCKED_WINDOW_ID,
  selectDocumentId,
  selectWindowById,
  useChatWindowsStore,
  useStore
} from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import throttle from 'lodash/throttle'
import { useEffect, useState } from 'react'

import { resolveHeadingBreadcrumbs } from '../utils/buildHeadingPath'

const BREADCRUMB_SYNC_THROTTLE_MS = 150
const EMPTY_BREADCRUMBS: ChatWindowBreadcrumb[] = []

/**
 * Keeps `useChatWindowsStore`'s window `headingPath` synced with the live ProseMirror document
 * for the active heading and returns it (`null` while resolving, `[]` when confirmed
 * removed). Subscribes to heading-affecting transactions so live collaborator renames,
 * moves, and deletes stay in sync with the TOC.
 */
export const useHeadingBreadcrumbPath = (
  windowId: string = DOCKED_WINDOW_ID
): ChatWindowBreadcrumb[] | null => {
  const headingId = useChatWindowsStore((state) => selectWindowById(state, windowId)?.headingId)
  const storeHeadingPath = useChatWindowsStore(
    (state) => selectWindowById(state, windowId)?.headingPath ?? EMPTY_BREADCRUMBS
  )
  const [resolvedHeadingId, setResolvedHeadingId] = useState<string | null>(null)

  const workspaceId = useStore(selectDocumentId)
  const editor = useStore((state) => state.settings.editor.instance)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const loading = useStore((state) => state.settings.editor.loading)

  useEffect(() => {
    if (!headingId || headingId === workspaceId) {
      setResolvedHeadingId(null)
      return
    }
    if (!editor || providerSyncing || editor.isDestroyed) return

    const sync = () => {
      if (editor.isDestroyed) return
      const next = resolveHeadingBreadcrumbs(editor, headingId) ?? []
      useChatWindowsStore.getState().setWindowHeadingPath(windowId, headingId, next)
      setResolvedHeadingId(headingId)
    }

    sync()

    const throttledSync = throttle(sync, BREADCRUMB_SYNC_THROTTLE_MS, {
      leading: true,
      trailing: true
    })

    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (transactionRequiresTocRebuild(transaction)) throttledSync()
    }

    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
      throttledSync.cancel()
    }
  }, [windowId, headingId, editor, providerSyncing, loading, workspaceId])

  if (!headingId || headingId === workspaceId || resolvedHeadingId !== headingId) {
    return null
  }

  return storeHeadingPath
}
