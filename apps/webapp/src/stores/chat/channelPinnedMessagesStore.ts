import type { TMsgRow } from '@types'
import { immer } from 'zustand/middleware/immer'

export interface ChannelPinnedMessagesState {
  pinnedMessages: Map<string, Map<string, TMsgRow>>
  addChannelPinnedMessage: (channelId: string, message: TMsgRow) => void
  removeChannelPinnedMessage: (channelId: string, messageId: string) => void
  bulkSetChannelPinnedMessages: (channelId: string, messages: TMsgRow[]) => void
}

const channelPinnedMessagesStore = immer<ChannelPinnedMessagesState>((set) => ({
  pinnedMessages: new Map(),

  addChannelPinnedMessage: (channelId, message) =>
    set((state) => {
      const channelMessages = state.pinnedMessages.get(channelId) ?? new Map<string, TMsgRow>()
      channelMessages.set(message.id, message)
      state.pinnedMessages.set(channelId, channelMessages)
    }),

  removeChannelPinnedMessage: (channelId, messageId) =>
    set((state) => {
      state.pinnedMessages.get(channelId)?.delete(messageId)
    }),

  bulkSetChannelPinnedMessages: (channelId, messages) =>
    set((state) => {
      const channelMessages = state.pinnedMessages.get(channelId) ?? new Map<string, TMsgRow>()
      messages.forEach((message) => channelMessages.set(message.id, message))
      state.pinnedMessages.set(channelId, channelMessages)
    })
}))

export default channelPinnedMessagesStore
