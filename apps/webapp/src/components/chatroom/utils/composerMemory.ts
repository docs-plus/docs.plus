import { useChatStore } from '@stores'
import type { TMsgRow } from '@types'
import { canCommentInDocument } from '@utils/documentAccessPolicy'

/** Enter reply mode for a message if commenting is currently allowed on the open document. */
export function beginReplyToMessage(message: TMsgRow | null | undefined): boolean {
  if (!message || !canCommentInDocument()) return false
  useChatStore.getState().setReplyMessageMemory(message.channel_id, message)
  document.dispatchEvent(new CustomEvent('editor:focus'))
  return true
}

/** Enter edit mode for a message if commenting is currently allowed on the open document. */
export function beginEditMessage(message: TMsgRow | null | undefined): boolean {
  if (!message || !canCommentInDocument()) return false
  useChatStore.getState().setEditMessageMemory(message.channel_id, message)
  return true
}
