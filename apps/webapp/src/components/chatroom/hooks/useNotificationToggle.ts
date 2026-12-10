import { getChannelNotifState, updateChannelNotifState } from '@api'
import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import * as toast from '@components/toast'
import { selectWindowById, useAuthStore, useChatWindowsStore } from '@stores'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabaseClient } from '@utils/supabase'
import { useCallback, useState } from 'react'

export type ChannelNotificationState = 'ALL' | 'MENTIONS' | 'MUTED'

/** Private query key — never imported outside this module. */
const channelNotifStateKey = (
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

/**
 * Optimistically writes a channel's notification state with `cancelQueries` + rollback.
 * Single writer shared by `useNotificationToggle`, `JoinBroadcastChannel`, and `notifications`.
 */
export async function setChannelNotificationState(
  queryClient: QueryClient,
  args: {
    channelId: string
    userId: string
    notifState: ChannelNotificationState
    clearInAppMute?: boolean
  }
): Promise<void> {
  const { channelId, userId, notifState, clearInAppMute = false } = args
  const key = channelNotifStateKey(channelId, userId)
  // A focus refetch in flight would overwrite the optimistic state.
  await queryClient.cancelQueries({ queryKey: key })
  const previous = queryClient.getQueryData<ChannelNotificationState>(key)
  queryClient.setQueryData(key, notifState)

  try {
    if (clearInAppMute) {
      const { error } = await supabaseClient
        .from('channel_members')
        .update({ notif_state: notifState, mute_in_app_notifications: false })
        .eq('channel_id', channelId)
        .eq('member_id', userId)
        .select()
      if (error) throw error
    } else {
      const { error } = await updateChannelNotifState({
        channelId,
        memberId: userId,
        notifState
      })
      if (error) throw error
    }
  } catch (error) {
    if (previous !== undefined) {
      queryClient.setQueryData(key, previous)
    } else {
      void queryClient.invalidateQueries({ queryKey: key })
    }
    throw error
  }
}

export const useNotificationToggle = () => {
  // A failed channel resolve leaves the row undefined, so the room error ends the bone.
  const { windowId, error: roomError } = useChatroomContext()
  // The resolved row, never the heading id (#402). A heading with no row has no setting.
  const channelId = useChatWindowsStore((state) => selectWindowById(state, windowId)?.channelId)
  const userId = useAuthStore((state) => state.profile?.id)
  const queryClient = useQueryClient()
  const [updateLoading, setUpdateLoading] = useState(false)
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

  const setNotificationState = useCallback(
    async (nextState: ChannelNotificationState) => {
      if (!channelId || !userId || nextState === notificationState) return

      setUpdateLoading(true)
      try {
        await setChannelNotificationState(queryClient, {
          channelId,
          userId,
          notifState: nextState
        })
      } catch (err) {
        console.error(err)
        toast.Error('Couldn’t update notification setting.')
      } finally {
        setUpdateLoading(false)
      }
    },
    [channelId, userId, notificationState, queryClient]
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
