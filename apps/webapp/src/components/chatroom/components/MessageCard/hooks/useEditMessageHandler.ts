import { beginEditMessage } from '@components/chatroom/utils/composerMemory'
import { TMsgRow } from '@types'
import { useCallback } from 'react'

export const useEditMessageHandler = () => {
  const editMessageHandler = useCallback((message: TMsgRow) => {
    beginEditMessage(message)
  }, [])

  return { editMessageHandler }
}
