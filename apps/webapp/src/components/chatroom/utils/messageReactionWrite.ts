import { emojiReaction, removeReaction } from '@api'
import type { TMsgRow } from '@types'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { captureUnknown } from '@utils/observability'

export function addMessageReaction(message: TMsgRow | null | undefined, emoji: string): boolean {
  if (!message || !canCommentInDocument()) return false
  void Promise.resolve(emojiReaction(message, emoji)).catch((error) =>
    captureUnknown(error, { tags: { surface: 'chat-action' } })
  )
  return true
}

export function removeMessageReaction(message: TMsgRow | null | undefined, emoji: string): boolean {
  if (!message || !canCommentInDocument()) return false
  void Promise.resolve(removeReaction(message, emoji)).catch((error) =>
    captureUnknown(error, { tags: { surface: 'chat-action' } })
  )
  return true
}
