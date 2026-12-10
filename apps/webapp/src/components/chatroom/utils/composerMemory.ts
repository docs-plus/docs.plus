import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { DOCKED_WINDOW_ID, useChatStore, useChatWindowsStore } from '@stores'
import type { TMsgRow } from '@types'
import { canCommentInDocument } from '@utils/documentAccessPolicy'

function resolveWindowIdForChannel(channelId: string): string | null {
  const state = useChatWindowsStore.getState()
  if (
    state.docked &&
    (state.docked.channelId === channelId || state.docked.headingId === channelId)
  ) {
    return state.docked.id
  }
  const floating = state.floating.find(
    (w) => !w.shaded && (w.channelId === channelId || w.headingId === channelId)
  )
  return floating?.id ?? null
}

export function beginReplyToMessage(
  message: TMsgRow | null | undefined,
  windowId?: string
): boolean {
  if (!message || !canCommentInDocument()) return false
  useChatStore.getState().setReplyMessageMemory(message.channel_id, message)
  const targetWindowId =
    windowId ??
    resolveWindowIdForChannel(message.channel_id) ??
    useChatWindowsStore.getState().activeWindowId ??
    DOCKED_WINDOW_ID
  composerEditorRegistry.focus(targetWindowId)
  return true
}

export function beginEditMessage(message: TMsgRow | null | undefined): boolean {
  if (!message || !canCommentInDocument()) return false
  useChatStore.getState().setEditMessageMemory(message.channel_id, message)
  return true
}
