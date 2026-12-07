import { beginReplyToMessage } from '@components/chatroom/utils/composerMemory'
import { TMsgRow } from '@types'
import { useCallback } from 'react'

export const useReplyInMessageHandler = () => {
  const replyInMessageHandler = useCallback(async (message: TMsgRow) => {
    beginReplyToMessage(message)
  }, [])

  return { replyInMessageHandler }
}
