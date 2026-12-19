import { deleteMessage, moderatorHideMessage } from '@api'
import * as toast from '@components/toast'
import { TMsgRow } from '@types'
import { canCommentInDocument, getCallerUserId } from '@utils/documentAccessPolicy'
import { captureUnknown } from '@utils/observability'
import { useCallback } from 'react'

export const useDeleteMessageHandler = () => {
  const deleteMessageHandler = useCallback(async (message: TMsgRow) => {
    if (!message || !canCommentInDocument()) return
    const callerUserId = getCallerUserId()
    const isOwnMessage = Boolean(callerUserId && message.user_id === callerUserId)
    const { error } = isOwnMessage
      ? await deleteMessage(message.channel_id, message.id)
      : await moderatorHideMessage(message.id)
    if (error) {
      captureUnknown(error, { tags: { surface: 'chat-action' } })
      toast.Error('Message not deleted')
      return
    }
    toast.Success('Message deleted')
  }, [])

  return { deleteMessageHandler }
}
