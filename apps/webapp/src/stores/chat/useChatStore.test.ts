import type { TAggregateChannelData } from '@api'
import type { Channel } from '@types'

import { useChatStore } from './useChatStore'

function makeAggregate(overrides: Partial<TAggregateChannelData> = {}): TAggregateChannelData {
  return {
    anchor_message_timestamp: '',
    channel_info: {
      id: 'ch-1',
      workspace_id: 'doc-1',
      heading_id: 'h-1',
      unread_message_count: 5
    } as Channel,
    channel_member_info: null,
    has_more_newer: false,
    has_more_older: false,
    is_user_channel_member: true,
    last_messages: [],
    last_read_message_id: '',
    last_read_message_timestamp: '',
    last_read_seq: 0,
    newer_cursor: '',
    older_cursor: '',
    peer_max_read_seq: 0,
    pinned_messages: [],
    total_messages_since_last_read: 0,
    unread_message: false,
    ...overrides
  }
}

describe('useChatStore.bootstrapChannel', () => {
  beforeEach(() => {
    useChatStore.getState().resetPadChatState()
  })

  it('bumps unreadRevision and dirtyHeadingIds, clamps under tail suppression, and ignores non-array pinned_messages', () => {
    const revBefore = useChatStore.getState().unreadRevision

    useChatStore.getState().bootstrapChannel(
      'ch-1',
      makeAggregate({
        pinned_messages: 'not-an-array' as unknown as TAggregateChannelData['pinned_messages']
      }),
      'u-1'
    )

    const afterBoot = useChatStore.getState()
    expect(afterBoot.unreadRevision).toBe(revBefore + 1)
    expect(afterBoot.dirtyHeadingIds).toEqual(['h-1'])
    expect(afterBoot.channels.get('ch-1')?.unread_message_count).toBe(5)
    expect(afterBoot.pinnedMessages.has('ch-1')).toBe(false)

    // When tail-suppressed, bootstrapping the channel clamps unread_message_count to 0.
    useChatStore.getState().setUnreadSuppressedChannel('ch-1', true)
    const revSuppressed = useChatStore.getState().unreadRevision

    useChatStore.getState().bootstrapChannel('ch-1', makeAggregate(), 'u-1')

    const afterSuppressed = useChatStore.getState()
    expect(afterSuppressed.unreadRevision).toBe(revSuppressed + 1)
    expect(afterSuppressed.dirtyHeadingIds).toEqual(['h-1'])
    expect(afterSuppressed.channels.get('ch-1')?.unread_message_count).toBe(0)
  })
})
