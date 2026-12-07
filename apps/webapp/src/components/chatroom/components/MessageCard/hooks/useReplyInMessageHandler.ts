import { canCommentInDocument } from '@hooks/isDocumentEditingLocked'
import { useChatStore } from '@stores'
import { TMsgRow } from '@types'
import { useCallback } from 'react'

export const useReplyInMessageHandler = () => {
  const setReplyMessageMemory = useChatStore((state) => state.setReplyMessageMemory)

  const replyInMessageHandler = useCallback(
    async (message: TMsgRow) => {
      if (!canCommentInDocument()) return
      setReplyMessageMemory(message.channel_id, message)
      document.dispatchEvent(new CustomEvent('editor:focus'))
    },
    [setReplyMessageMemory]
  )

  return { replyInMessageHandler }
}
