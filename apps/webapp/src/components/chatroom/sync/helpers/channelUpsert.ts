import { channelUnread } from '@services/channelUnread'
import type { Channel as TChannel } from '@types'

export const channelUpsert = (payload: { new: NonNullable<TChannel> }) => {
  channelUnread.syncServer({ kind: 'upsert-channel', channel: payload.new })
}
