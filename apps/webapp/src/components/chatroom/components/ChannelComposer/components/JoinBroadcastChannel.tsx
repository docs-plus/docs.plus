import { useJoinChannel } from '@components/chatroom/hooks/useJoinChannel'
import { setChannelNotificationState } from '@components/chatroom/hooks/useNotificationToggle'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useChatStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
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
      const prevMember = useChatStore.getState().channelMembers.get(channelId)?.get(user.id)

      setMute(muteOrUnmute)
      addChannelMember(channelId, {
        ...prevMember,
        id: user.id,
        notif_state: nextNotifState,
        mute_in_app_notifications: false
      })

      try {
        await setChannelNotificationState(queryClient, {
          channelId,
          userId: user.id,
          notifState: nextNotifState,
          clearInAppMute: true
        })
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
