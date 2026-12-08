import { createContext, useContext } from 'react'

import type { ChatroomContextValue } from './types/chatroom.types'

export const ChatroomContext = createContext<ChatroomContextValue | null>(null)

export const useOptionalChatroomContext = (): ChatroomContextValue | null =>
  useContext(ChatroomContext)

export const useChatroomContext = (): ChatroomContextValue => {
  const context = useContext(ChatroomContext)
  if (!context) {
    throw new Error('useChatroomContext must be used within a Chatroom component')
  }
  return context
}
