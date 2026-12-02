import { getChannelNotifState, updateChannelNotifState } from '@api'
import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import * as toast from '@components/toast'
import { useApi } from '@hooks/useApi'
import { useAuthStore, useChatStore } from '@stores'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

export type ChannelNotificationState = 'ALL' | 'MENTIONS' | 'MUTED'

export const channelNotifStateKey = (
  channelId: string | null | undefined,
  userId: string | null | undefined
) => ['channel-notif-state', channelId, userId] as const

const getNextNotificationState = (current: ChannelNotificationState): ChannelNotificationState => {
  const states: Record<ChannelNotificationState, ChannelNotificationState> = {
    ALL: 'MENTIONS',
    MENTIONS: 'MUTED',
    MUTED: 'ALL'
  }
  return states[current]
}

export const useNotificationToggle = () => {
  // The resolved row, never the heading id (#402). A heading with no row has no setting.
  const channelId = useChatStore((state) => state.chatRoom.channelId)
  const userId = useAuthStore((state) => state.profile?.id)
  // A failed channel resolve leaves the row undefined, so the room error ends the bone.
  const { error: roomError } = useChatroomContext()
  const queryClient = useQueryClient()
  // The state is per person, so a background sign-in does not keep the anonymous answer.
  const queryKey = channelNotifStateKey(channelId, userId)

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: async (): Promise<ChannelNotificationState> => {
      const { data, error } = await getChannelNotifState({ _channel_id: channelId as string })
      if (error) throw error
      return (data as ChannelNotificationState) ?? 'MENTIONS'
    },
    // A visitor has no setting and the toggle hides, so the read never runs for one.
    enabled: Boolean(channelId && userId),
    // A failed read keeps the default state at once, so the bone ends.
    retry: false
  })
  const notificationState: ChannelNotificationState = data ?? 'MENTIONS'
  // A disabled query is not loading, so an unresolved row (undefined) keeps the bone too.
  const fetchLoading = !roomError && (channelId === undefined || isLoading)

  const { request: updateNotifState, loading: updateLoading } = useApi(
    updateChannelNotifState,
    null,
    false
  )

  const setNotificationState = useCallback(
    async (nextState: ChannelNotificationState) => {
      if (!channelId || !userId || nextState === notificationState) return

      const previous = notificationState
      const key = channelNotifStateKey(channelId, userId)
      // A focus refetch in flight would overwrite the optimistic state.
      await queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData(key, nextState)

      try {
        await updateNotifState({ channelId, memberId: userId, notifState: nextState })
      } catch {
        // useApi logs and rethrows, so the old state comes back here.
        queryClient.setQueryData(key, previous)
        toast.Error('Couldn’t update notification setting.')
      }
    },
    [channelId, userId, notificationState, queryClient, updateNotifState]
  )

  const handleToggle = useCallback(async () => {
    await setNotificationState(getNextNotificationState(notificationState))
  }, [notificationState, setNotificationState])

  return {
    notificationState,
    loading: fetchLoading || updateLoading,
    fetchLoading,
    setNotificationState,
    handleToggle
  }
}
