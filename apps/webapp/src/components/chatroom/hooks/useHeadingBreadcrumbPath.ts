import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import type { Transaction } from '@tiptap/pm/state'
import throttle from 'lodash/throttle'
import { useEffect, useState } from 'react'

import { type HeadingBreadcrumbItem, resolveHeadingBreadcrumbs } from '../utils/buildHeadingPath'

const BREADCRUMB_SYNC_THROTTLE_MS = 150

const sameBreadcrumbPath = (
  prev: HeadingBreadcrumbItem[] | null,
  next: HeadingBreadcrumbItem[]
): boolean => {
  if (!prev || prev.length !== next.length) return false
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

/**
 * The open heading's breadcrumb path: null while it resolves, empty when the heading
 * cannot resolve (so the skeleton ends). Subscribes to heading-affecting transactions
 * so live collaborator renames, moves, and deletes stay in sync with the TOC.
 */
export const useHeadingBreadcrumbPath = (): HeadingBreadcrumbItem[] | null => {
  const setOrUpdateChatRoom = useChatStore((state) => state.setOrUpdateChatRoom)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const [headingPath, setHeadingPath] = useState<HeadingBreadcrumbItem[] | null>(null)

  const workspaceId = useStore(selectDocumentId)
  const editor = useStore((state) => state.settings.editor.instance)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const loading = useStore((state) => state.settings.editor.loading)

  useEffect(() => {
    if (!editor || !headingId || providerSyncing || editor.isDestroyed) return
    if (headingId === workspaceId) return

    let prev: HeadingBreadcrumbItem[] | null = null

    const sync = () => {
      if (editor.isDestroyed) return
      const next = resolveHeadingBreadcrumbs(editor, headingId) ?? []
      if (sameBreadcrumbPath(prev, next)) return
      prev = next
      setHeadingPath(next)
      setOrUpdateChatRoom('headingPath', next)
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

  return headingPath
}
