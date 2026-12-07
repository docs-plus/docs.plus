jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn().mockResolvedValue('ok')
  }
}))

jest.mock('@api', () => ({
  removeReaction: jest.fn().mockResolvedValue({ error: null }),
  toggleMessageBookmark: jest.fn().mockResolvedValue({ data: null, error: null }),
  pinMessage: jest.fn().mockResolvedValue({ data: null, error: null }),
  deleteMessage: jest.fn().mockResolvedValue({ error: null })
}))

jest.mock('@components/chatroom/ChatroomContext', () => ({
  useChatroomContext: jest.fn()
}))

jest.mock('@components/chatroom/components/MessageComposer/MessageComposer', () => ({
  __esModule: true,
  default: {
    ComposerLayout: () => <div data-testid="live-composer" />
  }
}))

jest.mock('@components/chatroom/components/skeleton', () => ({
  ChatroomComposerSkeleton: () => <div data-testid="composer-skeleton" />
}))

jest.mock('@components/chatroom/components/MessageCard/components/common/UserReadStatus', () => ({
  UserReadStatus: () => null
}))

jest.mock('@components/ui/HoverMenu', () => ({
  HoverMenuDropdown: ({ trigger }: { trigger: React.ReactNode }) => (
    <button type="button" aria-label="More actions">
      {trigger}
    </button>
  )
}))

import { removeReaction } from '@api'
import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import ChannelComposer from '@components/chatroom/components/ChannelComposer/ChannelComposer'
import { MessageCard } from '@components/chatroom/components/MessageCard/MessageCard'
import {
  AddReactionButton,
  ReactionList
} from '@components/chatroom/components/MessageCard/components/MessageFooter/components/MessageReactions/components'
import { useMessageActionMenuItems } from '@components/chatroom/components/MessageCard/hooks/useMessageActionMenuItems'
import { MessageCardProvider } from '@components/chatroom/components/MessageCard/MessageCardContext'
import { authStore, useChatStore, useStore } from '@stores'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { Profile, TGroupedMsgRow, TMsgRow } from '@types'
import type { DocumentMetadata } from '@utils/fetchDocument'
import type { DocumentEffectiveRole, DocumentGeneralAccess } from '@utils/isDocumentOwner'

const makeProfile = (id: string): Profile => ({
  id,
  username: id,
  email: `${id}@example.com`,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
  avatar_url: null,
  avatar_updated_at: null,
  display_name: null,
  full_name: null,
  status: 'ONLINE',
  user_details_json: null
})

const makeMessage = (overrides: Partial<TMsgRow> = {}): TMsgRow =>
  ({
    id: 'msg-1',
    channel_id: 'ch-1',
    user_id: 'viewer-1',
    content: 'Hello world',
    html: '<p>Hello world</p>',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
    edited_at: null,
    medias: [{ path: 'u/ch-1/file.png', type: 'image', name: 'file.png' }],
    metadata: null,
    reactions: {
      '👍': [{ user_id: 'viewer-1' }, { user_id: 'owner-1' }]
    },
    reply_to_message_id: null,
    type: 'text',
    seq: 1,
    ...overrides
  }) as unknown as TMsgRow

function setDocumentAccess(args: {
  profile: Profile | null
  generalAccess: DocumentGeneralAccess
  effectiveRole: DocumentEffectiveRole
}) {
  act(() => {
    authStore.setState({ profile: args.profile, loading: false })
    useStore.getState().setWorkspaceSettings({
      metadata: {
        documentId: 'doc-1',
        slug: 'shared-doc',
        title: 'Shared Doc',
        ownerId: 'owner-1',
        isPrivate: args.generalAccess === 'invite',
        readOnly: args.generalAccess !== 'edit',
        generalAccess: args.generalAccess,
        effectiveRole: args.effectiveRole,
        keywords: [],
        docClientId: 'public.doc-1'
      } as DocumentMetadata,
      providerStatus: 'saved',
      authorizedScope:
        args.effectiveRole === 'view' || args.effectiveRole === 'comment'
          ? 'readonly'
          : 'read-write',
      accessRemoved: false,
      workspaceJoin: 'joined'
    })
  })
}

function seedChannelMembership(channelId: string, userId: string | null) {
  act(() => {
    useChatStore.getState().setChatRoom('heading-1', 'doc-1')
    useChatStore.getState().setOrUpdateChatRoom('channelId', channelId)
    useChatStore.getState().bootstrapChannel(
      channelId,
      {
        channel_info: { id: channelId, type: 'PUBLIC', name: channelId, slug: channelId },
        is_user_channel_member: Boolean(userId),
        is_user_channel_owner: false,
        is_user_channel_admin: false,
        channel_member_info: userId ? { member_id: userId, channel_id: channelId } : null,
        pinned_messages: [],
        peer_max_read_seq: null
      } as never,
      userId ?? undefined
    )
  })
}

describe('Can view chatroom read-only lock', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useChatStore.getState().resetPadChatState()
    useChatStore.getState().commitChatRoomClose({ clearMemories: true })
    jest.mocked(useChatroomContext).mockReturnValue({
      channelId: 'ch-1',
      variant: 'desktop',
      error: null,
      isChannelDataLoaded: true,
      isFeedReady: true,
      listRef: { current: null }
    } as never)
  })

  it('renders read-only notice instead of composer for signed-in and signed-out Can view readers', () => {
    // Signed-in Can view user with existing channel row.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'invite',
      effectiveRole: 'view'
    })
    seedChannelMembership('ch-1', 'viewer-1')

    const { rerender } = render(<ChannelComposer />)
    expect(screen.getByText('You have view-only access to this document.')).toBeTruthy()
    expect(screen.queryByTestId('live-composer')).toBeNull()
    expect(screen.queryByRole('button', { name: /join channel/i })).toBeNull()

    // Signed-out visitor on a public Can view document (no sign-in dead-end, no live composer).
    setDocumentAccess({
      profile: null,
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    jest.mocked(useChatroomContext).mockReturnValue({
      channelId: '',
      variant: 'desktop',
      error: null,
      isChannelDataLoaded: true,
      isFeedReady: true,
      listRef: { current: null }
    } as never)

    rerender(<ChannelComposer />)
    expect(screen.getByText('You have view-only access to this document.')).toBeTruthy()
    expect(screen.queryByTestId('live-composer')).toBeNull()

    // Can comment user still receives the live composer.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'comment',
      effectiveRole: 'comment'
    })
    seedChannelMembership('ch-1', 'viewer-1')
    jest.mocked(useChatroomContext).mockReturnValue({
      channelId: 'ch-1',
      variant: 'desktop',
      error: null,
      isChannelDataLoaded: true,
      isFeedReady: true,
      listRef: { current: null }
    } as never)

    rerender(<ChannelComposer />)
    expect(screen.getByTestId('live-composer')).toBeTruthy()
    expect(screen.queryByText('You have view-only access to this document.')).toBeNull()
  })

  it('keeps reaction counts readable while making reaction toggles inert and hiding AddReactionButton', () => {
    const message = makeMessage() as TGroupedMsgRow
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    seedChannelMembership('ch-1', 'viewer-1')

    const { container, rerender } = render(
      <MessageCardProvider message={message} index={0}>
        <AddReactionButton />
        <ReactionList />
      </MessageCardProvider>
    )

    expect(screen.queryByRole('button', { name: 'Add reaction' })).toBeNull()
    expect(container.querySelectorAll('button')).toHaveLength(0)
    expect(screen.getByText('2')).toBeTruthy()

    const staticPill = screen.getByText('2').parentElement!
    fireEvent.click(staticPill)
    expect(removeReaction).not.toHaveBeenCalled()

    // Upgrading to Can comment restores interactive own-reaction toggle and AddReactionButton.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'comment',
      effectiveRole: 'comment'
    })
    rerender(
      <MessageCardProvider message={message} index={0}>
        <AddReactionButton />
        <ReactionList />
      </MessageCardProvider>
    )

    expect(screen.getByRole('button', { name: 'Add reaction' })).toBeTruthy()
    const reactionToggle = screen.getByRole('button', { name: /Remove your 👍 reaction/i })
    fireEvent.click(reactionToggle)
    expect(removeReaction).toHaveBeenCalledWith(message, '👍')
  })

  it('omits mutating actions from useMessageActionMenuItems and HoverMenuActions in Can view', () => {
    const ownMessage = makeMessage({ user_id: 'viewer-1' })

    // Signed-in Can view user (even on their own historical message): non-mutating actions only.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    seedChannelMembership('ch-1', 'viewer-1')

    const viewMenu = renderHook(() =>
      useMessageActionMenuItems(ownMessage, { includeReaction: true })
    )
    const visibleViewIds = viewMenu.result.current.items
      .filter((item) => item.display)
      .map((item) => item.id)

    expect(visibleViewIds).toEqual(['copy-link', 'download', 'bookmark'])

    // Signed-out Can view user omits bookmark as well, keeping only copy-link and download.
    setDocumentAccess({
      profile: null,
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    viewMenu.rerender()
    expect(viewMenu.result.current.items.filter((item) => item.display).map((i) => i.id)).toEqual([
      'copy-link',
      'download'
    ])

    // HoverMenuActions hides EmojiReaction, Reply, and ReplyInThread in Can view.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    const { rerender } = render(
      <MessageCardProvider message={ownMessage as TGroupedMsgRow} index={0}>
        <MessageCard.Actions.HoverMenu />
      </MessageCardProvider>
    )
    expect(screen.queryByRole('button', { name: 'Add reaction' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reply to message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reply in thread' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Bookmark' })).toBeTruthy()

    // Can comment restores Reply, Add reaction, Reply in thread, Edit, and Delete for own message.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'comment',
      effectiveRole: 'comment'
    })
    viewMenu.rerender()
    expect(viewMenu.result.current.items.filter((item) => item.display).map((i) => i.id)).toEqual([
      'reply',
      'add-reaction',
      'copy-link',
      'download',
      'bookmark',
      'reply-in-thread',
      'edit',
      'delete'
    ])

    rerender(
      <MessageCardProvider message={ownMessage as TGroupedMsgRow} index={0}>
        <MessageCard.Actions.HoverMenu />
      </MessageCardProvider>
    )
    expect(screen.getByRole('button', { name: 'Add reaction' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reply to message' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reply in thread' })).toBeTruthy()
  })
})
