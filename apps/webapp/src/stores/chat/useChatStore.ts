import type { TAggregateChannelData } from '@api'
import type { Channel as TChannel, TMsgRow } from '@types'
import { enableMapSet } from 'immer'
import { create } from 'zustand'

import bookmark from './bookmark'
import channelMembersStore from './channelMembersStore'
import channelPinnedMessagesStore from './channelPinnedMessagesStore'
import channelUnreadSlice, {
  collectDirtyHeadingsForChannel,
  firstOrNull,
  isChannelSuppressed,
  syncHeadingIndexForUpsert
} from './channelUnreadSlice'
import emojiPickerStore from './emojiPickerStore'
import peerReadCursorStore from './peerReadCursorStore'
import workspaceSettingsStore from './workspaceSettingsStore'

enableMapSet()

export interface IStore
  extends
    ReturnType<typeof channelMembersStore>,
    ReturnType<typeof channelPinnedMessagesStore>,
    ReturnType<typeof channelUnreadSlice>,
    ReturnType<typeof workspaceSettingsStore>,
    ReturnType<typeof bookmark>,
    ReturnType<typeof emojiPickerStore>,
    ReturnType<typeof peerReadCursorStore> {
  /** Atomically lands channel metadata, membership, pins, and peer read cursor in 1 set(). */
  bootstrapChannel: (channelId: string, channelData: TAggregateChannelData, userId?: string) => void
  /** Atomically clears reply/edit/comment composer memories for the provided channel/heading keys in 1 set(). */
  clearChannelComposerMemories: (keys: readonly (string | null | undefined)[]) => void
  /** Atomically clears optimisticUnread + peerReadSeq + tail suppression for a closing room in 1 set(). */
  detachChannelUnreadSession: (channelId: string) => void
  /** Atomically applies channel_members row + unread sync in 1 set(). */
  syncChannelMemberState: (params: {
    channelId: string
    memberId: string
    unreadCount?: number
    memberRow?: Record<string, unknown>
  }) => void
  /** Atomically clears pad-scoped channel/unread maps on pad switch and sign-out. */
  resetPadChatState: () => void
}

export const useChatStore = create<IStore>((...props) => {
  const [set, get] = props
  return {
    ...workspaceSettingsStore(...props),
    ...channelMembersStore(...props),
    ...channelPinnedMessagesStore(...props),
    ...channelUnreadSlice(...props),
    ...bookmark(...props),
    ...emojiPickerStore(...props),
    ...peerReadCursorStore(...props),

    bootstrapChannel: (channelId, channelData, userId) => {
      const current = get()
      const patch: Partial<IStore> = {}

      const channelInfo = channelData.channel_info
      if (channelInfo) {
        const prev = current.channels.get(channelId)
        const next: NonNullable<TChannel> = {
          ...prev,
          ...channelInfo,
          id: channelInfo.id ?? prev?.id ?? channelId
        }
        if (isChannelSuppressed(current, channelId)) {
          next.unread_message_count = 0
        }
        const nextChannels = new Map(current.channels)
        nextChannels.set(channelId, next)
        const nextHeadingIndex = new Map(current.channelIdByHeadingId)
        syncHeadingIndexForUpsert(nextChannels, nextHeadingIndex, channelId, prev, next)

        patch.channels = nextChannels
        patch.channelIdByHeadingId = nextHeadingIndex
        patch.dirtyHeadingIds = collectDirtyHeadingsForChannel(channelId, prev, next)
        patch.unreadRevision = current.unreadRevision + 1
      }

      const nextWorkspaceChannels = new Map(current.workspaceSettings.channels)
      const existingSettings = nextWorkspaceChannels.get(channelId) ?? {}
      nextWorkspaceChannels.set(channelId, {
        ...existingSettings,
        isUserChannelMember: channelData.is_user_channel_member || false,
        ...(channelInfo ? { channelInfo } : {})
      })
      patch.workspaceSettings = { channels: nextWorkspaceChannels }

      if (userId && channelData.channel_member_info) {
        const nextChannelMembers = new Map(current.channelMembers)
        const members = new Map(nextChannelMembers.get(channelId))
        members.set(userId, { ...channelData.channel_member_info, id: userId })
        nextChannelMembers.set(channelId, members)
        patch.channelMembers = nextChannelMembers
      }

      if (Array.isArray(channelData.pinned_messages)) {
        const nextPinnedMessages = new Map(current.pinnedMessages)
        const pinned = new Map<string, TMsgRow>()
        for (const row of channelData.pinned_messages) {
          const messageId = row.message_id || row.id
          if (messageId) pinned.set(messageId, { ...row, id: messageId })
        }
        nextPinnedMessages.set(channelId, pinned)
        patch.pinnedMessages = nextPinnedMessages
      }

      const peerSeq = channelData.peer_max_read_seq
      if (typeof peerSeq === 'number') {
        const prevSeq = current.peerReadSeq.get(channelId) ?? 0
        if (peerSeq > prevSeq) {
          const nextPeerReadSeq = new Map(current.peerReadSeq)
          nextPeerReadSeq.set(channelId, peerSeq)
          patch.peerReadSeq = nextPeerReadSeq
        }
      }

      set(patch)
    },

    clearChannelComposerMemories: (keys) => {
      const uniqueKeys = Array.from(new Set(keys.filter((key): key is string => Boolean(key))))
      if (uniqueKeys.length === 0) return

      const current = get()
      const nextChannels = new Map(current.workspaceSettings.channels)
      let mutated = false
      for (const key of uniqueKeys) {
        const existing = nextChannels.get(key)
        if (!existing) continue
        if (
          existing.replyMessageMemory ||
          existing.editMessageMemory ||
          existing.commentMessageMemory
        ) {
          nextChannels.set(key, {
            ...existing,
            replyMessageMemory: null,
            editMessageMemory: null,
            commentMessageMemory: null
          })
          mutated = true
        }
      }
      if (mutated) {
        set({ workspaceSettings: { channels: nextChannels } })
      }
    },

    detachChannelUnreadSession: (channelId) => {
      if (!channelId) return
      const current = get()
      const hadOptimistic = current.optimisticUnread.has(channelId)
      const hadPeerSeq = current.peerReadSeq.has(channelId)
      const wasSuppressed = isChannelSuppressed(current, channelId)
      if (!hadOptimistic && !hadPeerSeq && !wasSuppressed) return

      const nextOptimistic = hadOptimistic
        ? new Map(current.optimisticUnread)
        : current.optimisticUnread
      if (hadOptimistic) nextOptimistic.delete(channelId)

      const nextPeerReadSeq = hadPeerSeq ? new Map(current.peerReadSeq) : current.peerReadSeq
      if (hadPeerSeq) nextPeerReadSeq.delete(channelId)

      const nextSuppressedIds = wasSuppressed ? new Set(current.unreadSuppressedChannelIds) : null
      nextSuppressedIds?.delete(channelId)
      const nextSuppressedSingle = nextSuppressedIds ? firstOrNull(nextSuppressedIds) : null

      const unreadChanged = hadOptimistic || wasSuppressed
      const row = current.channels.get(channelId)

      set({
        ...(hadOptimistic ? { optimisticUnread: nextOptimistic } : {}),
        ...(hadPeerSeq ? { peerReadSeq: nextPeerReadSeq } : {}),
        ...(nextSuppressedIds
          ? {
              unreadSuppressedChannelIds: nextSuppressedIds,
              unreadSuppressedChannelId: nextSuppressedSingle
            }
          : {}),
        ...(unreadChanged
          ? {
              dirtyHeadingIds: collectDirtyHeadingsForChannel(channelId, row, row),
              unreadRevision: current.unreadRevision + 1
            }
          : {})
      })
    },

    syncChannelMemberState: ({ channelId, memberId, unreadCount, memberRow }) => {
      const current = get()
      const prevRow = current.channels.get(channelId)
      // `member_id=eq.<uid>` receives updates across all pads; ignore channels outside this pad.
      if (!prevRow) return

      let nextChannelMembers: Map<string, Map<string, unknown>> | undefined
      if (memberRow && !current.channelMembers.has(channelId)) {
        nextChannelMembers = new Map(current.channelMembers)
        const members = new Map<string, unknown>()
        members.set(memberId, { ...memberRow, id: memberId })
        nextChannelMembers.set(channelId, members)
      }

      if (typeof unreadCount !== 'number') {
        if (nextChannelMembers) {
          set({ channelMembers: nextChannelMembers })
        }
        return
      }

      const effectiveUnread = isChannelSuppressed(current, channelId) ? 0 : Math.max(0, unreadCount)
      const nextChannels = new Map(current.channels)
      const nextRow = { ...prevRow, unread_message_count: effectiveUnread }
      nextChannels.set(channelId, nextRow)

      let nextOptimistic: Map<string, number> | undefined
      if (current.optimisticUnread.has(channelId)) {
        nextOptimistic = new Map(current.optimisticUnread)
        nextOptimistic.set(channelId, effectiveUnread)
      }

      set({
        channels: nextChannels,
        ...(nextChannelMembers ? { channelMembers: nextChannelMembers } : {}),
        ...(nextOptimistic ? { optimisticUnread: nextOptimistic } : {}),
        dirtyHeadingIds: collectDirtyHeadingsForChannel(channelId, prevRow, nextRow),
        unreadRevision: current.unreadRevision + 1
      })
    },

    resetPadChatState: () => {
      const current = get()
      set({
        channels: new Map(),
        channelIdByHeadingId: new Map(),
        optimisticUnread: new Map(),
        channelMembers: new Map(),
        pinnedMessages: new Map(),
        peerReadSeq: new Map(),
        workspaceSettings: { channels: new Map() },
        unreadSuppressedChannelIds: new Set<string>(),
        unreadSuppressedChannelId: null,
        dirtyHeadingIds: 'all',
        unreadRevision: current.unreadRevision + 1
      })
    }
  }
})
