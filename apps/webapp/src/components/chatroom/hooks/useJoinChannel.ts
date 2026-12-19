import { joinChannel } from '@api'
import { useApi } from '@hooks/useApi'
import { channelUnread } from '@services/channelUnread'
import { useAuthStore, useChatStore } from '@stores'
import { useCallback } from 'react'

export function useJoinChannel(channelId: string) {
  const user = useAuthStore((state) => state.profile)
  const { loading, request } = useApi(joinChannel, null, false)
  const setWorkspaceChannelSetting = useChatStore((state) => state.setWorkspaceChannelSetting)
  const join = useCallback(async () => {
    if (!channelId || !user) return
    const { error, data } = await request({ channel_id: channelId })
    if (error) {
      console.error(error)
      return
    }
    const joined = Array.isArray(data) ? data[0] : data
    if (joined?.channel) {
      channelUnread.syncServer({ kind: 'upsert-channel', channel: joined.channel })
    }
    setWorkspaceChannelSetting(channelId, 'isUserChannelMember', true)
  }, [channelId, user, request, setWorkspaceChannelSetting])

  return { join, loading, user }
}
