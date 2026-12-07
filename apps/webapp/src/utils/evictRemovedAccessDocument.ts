import { useChatMediaGalleryStore } from '@components/chatroom/stores/chatMediaGalleryStore'
import { headingChat } from '@services/headingChat'
import { useSheetStore, useStore } from '@stores'
import { leaveDocumentRealtimeChannels } from '@utils/supabase/subscribePrivateTopic'

import {
  type ClearableMirror,
  SEALED_IDB_WIPE_TIMEOUT_MS,
  wipeSealedMirror
} from './exitSealedDocument'

let pendingAccessRemovalCleanup: Promise<void> | null = null

/** Wait for an active access-removal IndexedDB wipe and Realtime teardown before leaving. */
export async function waitForAccessRemovalCleanup(): Promise<void> {
  await pendingAccessRemovalCleanup
}

/**
 * Terminal access eviction (`4409` / `accessRemoved`): stop collab, exit chat, leave
 * Realtime channels, wipe IndexedDB, and flag `accessRemoved` to mount the blocking dialog.
 */
export function evictRemovedAccessDocument(args: {
  documentId?: string
  persistence?: ClearableMirror | null
  stopReconnect: () => void
  destroyProvider: () => void
  timeoutMs?: number
  leaveRealtime?: (documentId?: string) => Promise<void>
  closeChat?: () => void
}): Promise<void> {
  const store = useStore.getState()
  if (store.settings.accessRemoved && pendingAccessRemovalCleanup) {
    return pendingAccessRemovalCleanup
  }

  // Flag removal before provider teardown so no frame flashes SlugPageLoader or SyncErrorCard.
  store.setWorkspaceSetting('accessRemoved', true)
  args.stopReconnect()
  args.destroyProvider()
  useStore.getState().setWorkspaceSetting('hocuspocusProvider', null)
  ;(args.closeChat ?? (() => headingChat.close('access-revoked')))()
  useSheetStore.getState().closeSheet()
  useChatMediaGalleryStore.getState().closeGallery()

  const cleanup = Promise.all([
    wipeSealedMirror(
      args.documentId,
      args.persistence,
      args.timeoutMs ?? SEALED_IDB_WIPE_TIMEOUT_MS
    ),
    (args.leaveRealtime ?? leaveDocumentRealtimeChannels)(args.documentId).catch(() => {})
  ]).then(() => undefined)

  pendingAccessRemovalCleanup = cleanup
  return cleanup
}
