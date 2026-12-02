import type { CommentMessageMemory, ComposerMessageMemory, TChannelSettings } from '@types'
import { immer } from 'zustand/middleware/immer'

type WorkspaceSettings = {
  channels: Map<string, TChannelSettings>
}

type MemorySlot = 'commentMessageMemory' | 'replyMessageMemory' | 'editMessageMemory'

export interface IWorkspaceSettingsStore {
  workspaceSettings: WorkspaceSettings
  setWorkspaceChannelSetting: <K extends keyof TChannelSettings>(
    channelId: string,
    key: K,
    value: TChannelSettings[K]
  ) => void
  setCommentMessageMemory: (channelId: string, message: CommentMessageMemory | null) => void
  setReplyMessageMemory: (channelId: string, message: ComposerMessageMemory | null) => void
  setEditMessageMemory: (channelId: string, message: ComposerMessageMemory | null) => void
}

const useWorkspaceSettingsStore = immer<IWorkspaceSettingsStore>((set) => {
  const setMemory = <K extends MemorySlot>(
    key: K,
    channelId: string,
    message: TChannelSettings[K]
  ) => {
    set((state) => {
      const channelSettings =
        state.workspaceSettings.channels.get(channelId) ?? ({} as TChannelSettings)
      // One memory slot at a time — clear the others first.
      channelSettings.replyMessageMemory = null
      channelSettings.editMessageMemory = null
      channelSettings.commentMessageMemory = null
      channelSettings[key] = message
      state.workspaceSettings.channels.set(channelId, channelSettings)
    })
  }

  return {
    workspaceSettings: {
      channels: new Map()
    },

    setWorkspaceChannelSetting: (channelId, key, value) => {
      set((state) => {
        const channelSettings =
          state.workspaceSettings.channels.get(channelId) ?? ({} as TChannelSettings)
        channelSettings[key] = value
        state.workspaceSettings.channels.set(channelId, channelSettings)
      })
    },

    setCommentMessageMemory: (channelId, message) => {
      setMemory('commentMessageMemory', channelId, message)
    },

    setReplyMessageMemory: (channelId, message) => {
      setMemory('replyMessageMemory', channelId, message)
    },

    setEditMessageMemory: (channelId, message) => {
      setMemory('editMessageMemory', channelId, message)
    }
  }
})

export default useWorkspaceSettingsStore
