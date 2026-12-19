import { getChannels, getChannelsWithMessageCounts, joinWorkspace, setDocumentFollow } from '@api'
import { FOLLOW_INTENT_PARAM } from '@components/TipTap/toolbar/desktop/documentSettingsRows'
import * as toast from '@components/toast'
import { channelUnread } from '@services/channelUnread'
import { readPersistedPadMode } from '@services/desktopReadingMode'
import { setDocumentFollowCached } from '@services/documentFollow'
import { headingChat } from '@services/headingChat'
import { useAuthStore, useStore } from '@stores'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import type { Channel } from '@types'
import type { DocumentMetadata } from '@utils/fetchDocument'
import { logger } from '@utils/logger'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import useTouchDocumentOpened from './useTouchDocumentOpened'

// A visitor has no read cursor, so the channel total stands in for the unread count.
async function fetchChannels(documentId: string, userId: string | undefined): Promise<Channel[]> {
  if (!userId) {
    const { data: channelMessageCounts } = await getChannelsWithMessageCounts(documentId)
    return (
      channelMessageCounts?.map((channel: Channel) =>
        channel ? { ...channel, unread_message_count: channel.count?.message_count || 0 } : channel
      ) || []
    )
  }

  const { data } = await getChannels(documentId, userId)
  return data || []
}

/**
 * `?follow=1` is a visitor's Follow intent carried through sign-in. Read and strip it in one
 * step, so a StrictMode double effect or a second join answer cannot apply it twice.
 */
function consumeFollowIntent(): boolean {
  const url = new URL(window.location.href)
  if (url.searchParams.get(FOLLOW_INTENT_PARAM) !== '1') return false
  url.searchParams.delete(FOLLOW_INTENT_PARAM)
  // Keep `history.state`: the Next router reads it to restore the page on Back.
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  return true
}

/** Needs the membership row, so it runs only after `join_workspace` answered. */
async function applyFollowIntent(
  queryClient: QueryClient,
  documentId: string,
  userId: string
): Promise<void> {
  try {
    const res = await setDocumentFollow({ documentId, follow: true })
    if (res.error || !res.data) throw res.error ?? new Error('No membership row')
    setDocumentFollowCached(queryClient, { documentId, userId, follow: true })
    toast.Success('Following document updates')
  } catch (error) {
    logger.error('[follow intent]', error, { documentId })
    toast.Error('Could not follow this document')
  }
}

const isChatBanError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; message?: unknown }
  return (
    record.code === '42501' &&
    typeof record.message === 'string' &&
    /removed from chat/i.test(record.message)
  )
}

/**
 * The Pad session. It seeds the store, loads channels and joins the workspace.
 * The pad page stays mounted across a document switch, so all three reset for a new one.
 * It never gates rendering: the provider stays the page's only gate.
 */
export default function usePadSession(doc: DocumentMetadata): void {
  const { documentId } = doc
  const queryClient = useQueryClient()
  const userId = useAuthStore((state) => state.profile?.id)
  const authLoading = useAuthStore((state) => state.loading)
  const sessionKey = `${userId ?? ''}:${documentId}`
  // The key whose channel load ended, either way. The join waits for it.
  const [channelsSettledKey, setChannelsSettledKey] = useState('')
  const channelsLoading = channelsSettledKey !== sessionKey
  const channelsLoadedKeyRef = useRef('')
  const joinKeyRef = useRef('')

  // Close A's rooms and flush drafts before B paints, while the presence channel is still A's.
  useLayoutEffect(() => () => headingChat.closeAll('silent'), [documentId])

  // Reset channels, optimistic unreads, member rows, and tail suppression atomically
  // on pad switch. Forget the loaded key too: A -> B -> A must reload A's channels.
  useEffect(() => {
    channelsLoadedKeyRef.current = ''
    channelUnread.resetPad()
  }, [documentId])

  // Hydrate personal desktop mode per document; Axis 1 access/lock updates keep the same
  // documentId so they never overwrite `padMode`. Reset on unmount so non-pad routes start clean.
  useEffect(() => {
    useStore.getState().setWorkspaceSetting('padMode', readPersistedPadMode(documentId))
    return () => {
      useStore.getState().setWorkspaceSetting('padMode', 'editing')
    }
  }, [documentId])

  useEffect(() => {
    if (authLoading || channelsLoadedKeyRef.current === sessionKey) return
    let live = true
    fetchChannels(documentId, userId)
      .then((channels) => {
        if (!live) return
        channelUnread.syncServer({ kind: 'hydrate', channels })
        channelsLoadedKeyRef.current = sessionKey
      })
      .catch((err) => logger.error('[Workspace initialization error]', err, { documentId }))
      .finally(() => {
        if (live) setChannelsSettledKey(sessionKey)
      })
    return () => {
      live = false
    }
  }, [authLoading, sessionKey, documentId, userId])

  // `metadata.documentId` is also the workspace id. A passive effect, so the presence
  // channel moves only after the room closed above.
  useEffect(() => {
    useStore.getState().setWorkspaceSetting('metadata', doc)
  }, [doc])

  // `joined` means this user joined this document's workspace. Chat writes and the
  // Follow toggle need that row. A new pair resets it; a late answer for an old pair
  // does nothing.
  useEffect(() => {
    joinKeyRef.current = sessionKey
    useStore.getState().setWorkspaceSetting('workspaceJoin', 'pending')
    return () => {
      joinKeyRef.current = ''
    }
  }, [sessionKey])

  useEffect(() => {
    if (!userId || !documentId || channelsLoading) return
    const { setWorkspaceSetting } = useStore.getState()
    // join_workspace (SECURITY DEFINER) is the only writer of the workspace row.
    joinWorkspace({ workspaceId: documentId })
      .then((response) => {
        if (joinKeyRef.current !== sessionKey) return
        if (response.error) throw response.error
        setWorkspaceSetting('workspaceJoin', 'joined')
        if (consumeFollowIntent()) return applyFollowIntent(queryClient, documentId, userId)
      })
      .catch((error) => {
        if (joinKeyRef.current !== sessionKey) return
        if (isChatBanError(error)) {
          setWorkspaceSetting('workspaceJoin', 'banned')
          return
        }
        console.error('[workspace], joinWorkspaceRequest!', error)
        setWorkspaceSetting('workspaceJoin', 'failed')
      })
  }, [userId, documentId, channelsLoading, sessionKey, queryClient])

  useTouchDocumentOpened(documentId, doc.ownerId)
}
