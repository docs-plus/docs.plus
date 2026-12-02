import { enableMapSet } from 'immer'
import { create } from 'zustand'

import bookmark from './bookmark'
import bootstrapStore from './bootstrapStore'
import channelMembersStore from './channelMembersStore'
import channelPinnedMessagesStore from './channelPinnedMessagesStore'
import channelsStore from './channelsStore'
import chatRoom from './chatroom'
import emojiPickerStore from './emojiPickerStore'
import optimisticUnreadStore from './optimisticUnreadStore'
import peerReadCursorStore from './peerReadCursorStore'
import unreadSuppressionStore from './unreadSuppressionStore'
import workspaceSettingsStore from './workspaceSettingsStore'

enableMapSet()

export interface IStore
  extends
    ReturnType<typeof channelMembersStore>,
    ReturnType<typeof channelPinnedMessagesStore>,
    ReturnType<typeof channelsStore>,
    ReturnType<typeof chatRoom>,
    ReturnType<typeof workspaceSettingsStore>,
    ReturnType<typeof bookmark>,
    ReturnType<typeof emojiPickerStore>,
    ReturnType<typeof optimisticUnreadStore>,
    ReturnType<typeof peerReadCursorStore>,
    ReturnType<typeof unreadSuppressionStore>,
    ReturnType<typeof bootstrapStore> {
  /** Atomically clears pad-scoped channel/unread maps on pad switch and sign-out. */
  resetPadChatState: () => void
}

export const useChatStore = create<IStore>((...props) => {
  const [set] = props
  return {
    ...workspaceSettingsStore(...props),
    ...channelMembersStore(...props),
    ...channelPinnedMessagesStore(...props),
    ...chatRoom(...props),
    ...channelsStore(...props),
    ...bookmark(...props),
    ...emojiPickerStore(...props),
    ...optimisticUnreadStore(...props),
    ...peerReadCursorStore(...props),
    ...unreadSuppressionStore(...props),
    ...bootstrapStore(...props),
    resetPadChatState: () => {
      set({
        channels: new Map(),
        optimisticUnread: new Map(),
        channelMembers: new Map(),
        pinnedMessages: new Map(),
        peerReadSeq: new Map(),
        workspaceSettings: { channels: new Map() },
        unreadSuppressedChannelId: null
      })
    }
  }
})
