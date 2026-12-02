import { supabaseClient } from '@utils/supabase'

type Tupdate = {
  channelId: string
  memberId: string
  notifState: 'ALL' | 'MENTIONS' | 'MUTED'
}

export const updateChannelNotifState = async ({ channelId, memberId, notifState }: Tupdate) => {
  return supabaseClient
    .from('channel_members')
    .update({
      notif_state: notifState
    })
    .eq('channel_id', channelId)
    .eq('member_id', memberId)
}
