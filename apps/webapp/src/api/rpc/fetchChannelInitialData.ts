import type { Channel as TChannel, Database, TMsgRow } from '@types'
import { supabaseClient } from '@utils/supabase'

export type TAggregateChannelArg =
  Database['public']['Functions']['get_channel_aggregate_data']['Args']

type RawAggregateChannelData =
  Database['public']['Functions']['get_channel_aggregate_data']['Returns'][number]

export type TAggregatePinnedMessage = TMsgRow & { message_id?: string | null }

export type TAggregateChannelData = Omit<
  RawAggregateChannelData,
  'channel_info' | 'channel_member_info' | 'pinned_messages'
> & {
  channel_info: TChannel
  channel_member_info: Record<string, unknown> | null
  pinned_messages: TAggregatePinnedMessage[] | null
}

export const fetchChannelInitialData = (arg: TAggregateChannelArg) =>
  supabaseClient
    .rpc('get_channel_aggregate_data', {
      input_channel_id: arg.input_channel_id,
      message_limit: arg.message_limit ?? 20,
      anchor_message_id: arg.anchor_message_id ?? undefined
    })
    .single()
    .then((res) => ({
      data: res.data as unknown as TAggregateChannelData,
      error: res.error
    }))
