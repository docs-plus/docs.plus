import { useJoinChannel } from '@components/chatroom/hooks/useJoinChannel'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useChatStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
import { supabaseClient } from '@utils/supabase'
import { useCallback, useEffect, useState } from 'react'

import { useChatroomContext } from '../../../ChatroomContext'
import { ChannelComposerSurface } from './ChannelComposerSurface'

export default function JoinBroadcastChannel() {
  const { channelId } = useChatroomContext()
  const { join, loading: joinLoading, user } = useJoinChannel(channelId)
  const queryClient = useQueryClient()

  const [mute, setMute] = useState(false)
  const channelSettings = useChatStore(
    (state) => state.workspaceSettings.channels.get(channelId) ?? null
  )
  const { isUserChannelMember } = channelSettings || {}
  const channelMemberInfo = useChatStore((state) => state.channelMembers.get(channelId))
  const addChannelMember = useChatStore((state) => state.addChannelMember)

  useEffect(() => {
    if (!channelMemberInfo || !user) return
    const currentChannelMember = channelMemberInfo.get(user.id)
    setMute(
      currentChannelMember?.notif_state === 'MUTED' ||
        currentChannelMember?.mute_in_app_notifications === true
    )
  }, [channelMemberInfo, user])

  const muteHandler = useCallback(
    async (muteOrUnmute: boolean) => {
      if (!user?.id) return
      const prevMute = mute
      const nextNotifState = muteOrUnmute ? 'MUTED' : 'ALL'
      const queryKey = ['channel-notif-state', channelId, user.id]
      const prevMember = useChatStore.getState().channelMembers.get(channelId)?.get(user.id)
      const prevQueryState = queryClient.getQueryData(queryKey)

      setMute(muteOrUnmute)
      addChannelMember(channelId, {
        ...prevMember,
        id: user.id,
        notif_state: nextNotifState,
        mute_in_app_notifications: false
      })
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, nextNotifState)

      try {
        const { error } = await supabaseClient
          .from('channel_members')
          .update({ notif_state: nextNotifState, mute_in_app_notifications: false })
          .eq('channel_id', channelId)
          .eq('member_id', user.id)
          .select()
        if (error) throw error
      } catch (error) {
        console.error(error)
        setMute(prevMute)
        addChannelMember(
          channelId,
          prevMember ?? {
            id: user.id,
            notif_state: prevMute ? 'MUTED' : 'ALL',
            mute_in_app_notifications: false
          }
        )
        if (prevQueryState !== undefined) {
          queryClient.setQueryData(queryKey, prevQueryState)
        } else {
          void queryClient.invalidateQueries({ queryKey })
        }
      }
    },
    [user, channelId, mute, addChannelMember, queryClient]
  )

  if (!user || !channelId) return null

  return (
    <ChannelComposerSurface>
      {isUserChannelMember ? (
        <Button
          variant="ghost"
          shape="wide"
          size="sm"
          startIcon={mute ? Icons.notifications : Icons.notificationsOff}
          onClick={() => muteHandler(!mute)}>
          {mute ? 'Unmute notifications' : 'Mute notifications'}
        </Button>
      ) : (
        <Button
          variant="primary"
          shape="wide"
          size="sm"
          startIcon={Icons.userPlus}
          onClick={() => void join()}
          loading={joinLoading}>
          Join channel
        </Button>
      )}
    </ChannelComposerSurface>
  )
}
