import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import throttle from 'lodash/throttle'
import { useEffect, useState } from 'react'

import { type HeadingBreadcrumbItem, resolveHeadingBreadcrumbs } from '../utils/buildHeadingPath'

const BREADCRUMB_SYNC_THROTTLE_MS = 150

const sameBreadcrumbPath = (
  prev: readonly Partial<HeadingBreadcrumbItem>[],
  next: readonly HeadingBreadcrumbItem[]
): boolean => {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    if (
      prev[i]?.id !== next[i]?.id ||
      prev[i]?.text !== next[i]?.text ||
      prev[i]?.url !== next[i]?.url
    ) {
      return false
    }
  }
  return true
}

const isBreadcrumbItem = (
  item: Partial<HeadingBreadcrumbItem> | undefined
): item is HeadingBreadcrumbItem =>
  typeof item?.id === 'string' && typeof item?.text === 'string' && typeof item?.url === 'string'

/**
 * Keeps `useChatStore.chatRoom.headingPath` synced with the live ProseMirror document
 * for the active heading and returns it (`null` while resolving, `[]` when confirmed
 * removed). Subscribes to heading-affecting transactions so live collaborator renames,
 * moves, and deletes stay in sync with the TOC.
 */
export const useHeadingBreadcrumbPath = (): HeadingBreadcrumbItem[] | null => {
  const setOrUpdateChatRoom = useChatStore((state) => state.setOrUpdateChatRoom)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const storeHeadingPath = useChatStore((state) => state.chatRoom.headingPath)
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
      const current = useChatStore.getState().chatRoom
        .headingPath as Partial<HeadingBreadcrumbItem>[]
      if (!sameBreadcrumbPath(current, next)) {
        setOrUpdateChatRoom('headingPath', next)
      }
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
  }, [headingId, editor, providerSyncing, loading, workspaceId, setOrUpdateChatRoom])

  if (!headingId || headingId === workspaceId || resolvedHeadingId !== headingId) {
    return null
  }

  return storeHeadingPath.every(isBreadcrumbItem) ? storeHeadingPath : null
}
