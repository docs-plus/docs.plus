import { deleteMessage } from '@api'
import * as toast from '@components/toast'
import { TMsgRow } from '@types'
import { canCommentInDocument } from '@utils/documentAccessPolicy'
import { captureUnknown } from '@utils/observability'
import { useCallback } from 'react'

export const useDeleteMessageHandler = () => {
  const deleteMessageHandler = useCallback(async (message: TMsgRow) => {
    if (!message || !canCommentInDocument()) return
    const { error } = await deleteMessage(message.channel_id, message.id)
    if (error) {
      captureUnknown(error, { tags: { surface: 'chat-action' } })
      toast.Error('Message not deleted')
      return
    }
    toast.Success('Message deleted')
  }, [])

  return { deleteMessageHandler }
}
