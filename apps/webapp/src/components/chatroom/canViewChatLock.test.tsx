jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn().mockResolvedValue('ok')
  }
}))

jest.mock('@api', () => ({
  emojiReaction: jest.fn().mockResolvedValue({ error: null }),
  removeReaction: jest.fn().mockResolvedValue({ error: null }),
  toggleMessageBookmark: jest.fn().mockResolvedValue({ data: null, error: null }),
  pinMessage: jest.fn().mockResolvedValue({ data: null, error: null }),
  deleteMessage: jest.fn().mockResolvedValue({ error: null }),
  updateMessage: jest.fn().mockResolvedValue({ data: null, error: null }),
  sendCommentMessage: jest.fn().mockResolvedValue({ data: null, error: null })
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

jest.mock('@components/chatroom/components/MessageComposer/hooks/useTiptapEditor', () => ({
  useTiptapEditor: jest.fn()
}))

jest.mock('@components/chatroom/components/skeleton', () => ({
  ChatroomComposerSkeleton: () => <div data-testid="composer-skeleton" />
}))

jest.mock('@components/chatroom/components/MessageCard/components/common/UserReadStatus', () => ({
  UserReadStatus: () => null
}))

jest.mock('./components/ChatList/MessageHoverMenu', () => ({
  useOptionalHoverMenuContext: () => null,
  HoverMenuDropdown: ({ trigger }: { trigger: React.ReactNode }) => (
    <button type="button" aria-label="More actions">
      {trigger}
    </button>
  )
}))

import {
  deleteMessage,
  emojiReaction,
  removeReaction,
  sendCommentMessage,
  updateMessage
} from '@api'
import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import ChannelComposer from '@components/chatroom/components/ChannelComposer/ChannelComposer'
import { MessageCard } from '@components/chatroom/components/MessageCard/MessageCard'
import {
  AddReactionButton,
  ReactionList
} from '@components/chatroom/components/MessageCard/components/MessageFooter/components/MessageReactions/components'
import { useDeleteMessageHandler } from '@components/chatroom/components/MessageCard/hooks/useDeleteMessageHandler'
import { useMessageActionMenuItems } from '@components/chatroom/components/MessageCard/hooks/useMessageActionMenuItems'
import { useReplyInThreadHandler } from '@components/chatroom/components/MessageCard/hooks/useReplyInThreadHandler'
import { MessageCardProvider } from '@components/chatroom/components/MessageCard/MessageCardContext'
import { useComposerSession } from '@components/chatroom/components/MessageComposer/hooks/useComposerSession'
import { useTiptapEditor } from '@components/chatroom/components/MessageComposer/hooks/useTiptapEditor'
import { addMessageReaction } from '@components/chatroom/utils/messageReactionWrite'
import { authStore, DOCKED_WINDOW_ID, useChatStore, useChatWindowsStore, useStore } from '@stores'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { Profile, TGroupedMsgRow, TMsgRow } from '@types'
import type { DocumentEffectiveRole, DocumentGeneralAccess } from '@utils/documentAccessPolicy'
import type { DocumentMetadata } from '@utils/fetchDocument'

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
    useChatWindowsStore.getState().openDocked({
      headingId: 'heading-1',
      documentId: 'doc-1',
      channelId
    })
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
    useChatWindowsStore.getState().resetAll()
    jest.mocked(useChatroomContext).mockReturnValue({
      windowId: DOCKED_WINDOW_ID,
      headingId: 'heading-1',
      surface: 'docked',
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

    // HoverMenuActions hides write controls in Can view and promotes legal read-only actions
    // directly (Download, Bookmark, Copy link) without rendering an empty More menu.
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
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bookmark' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()

    // Can comment restores Reply, Add reaction, Edit, and Delete, but keeps Reply in thread hidden
    // because Reply in thread mutates the TipTap Y.Doc (`insertContentAt`).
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
    expect(screen.getByRole('button', { name: 'More actions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reply in thread' })).toBeNull()

    // Can edit unlocks Reply in thread in the More/context action menu while keeping it off the bar.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'edit',
      effectiveRole: 'edit'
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
    expect(screen.getByRole('button', { name: 'More actions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reply in thread' })).toBeNull()
  })

  it('agrees with useSendMessage on providerStatus error in ChannelComposer', () => {
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'edit',
      effectiveRole: 'edit'
    })
    seedChannelMembership('ch-1', 'viewer-1')
    act(() => {
      useStore.getState().setWorkspaceSetting('providerStatus', 'error')
    })

    render(<ChannelComposer />)
    expect(screen.queryByTestId('live-composer')).toBeNull()
    expect(
      screen.getByText('Commenting is unavailable while the document is disconnected.')
    ).toBeTruthy()
  })

  it('blocks Reply in thread handler on Can comment and closes all 3 Can view write bypasses', async () => {
    const ownMessage = makeMessage({ user_id: 'viewer-1' }) as TGroupedMsgRow
    const insertContentAt = jest.fn()
    const fakeEditor = {
      isDestroyed: false,
      state: { doc: { content: { childCount: 0, size: 0 } } },
      chain: () => ({ focus: () => ({ insertContentAt }) })
    }
    act(() => {
      useStore.getState().setWorkspaceEditorSetting('instance', fakeEditor as never)
    })

    // 1. Reply in thread handler refuses to mutate TipTap Y.Doc in Can comment.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'comment',
      effectiveRole: 'comment'
    })
    const threadHook = renderHook(() => useReplyInThreadHandler())
    threadHook.result.current.replyInThreadHandler(ownMessage)
    expect(insertContentAt).not.toHaveBeenCalled()

    // Switch to Can view and test all 3 formerly-open bypasses.
    setDocumentAccess({
      profile: makeProfile('viewer-1'),
      generalAccess: 'view',
      effectiveRole: 'view'
    })
    seedChannelMembership('ch-1', 'viewer-1')

    // Bypass 1: double-click reply on MessageCardProvider.
    const { container } = render(
      <MessageCardProvider message={ownMessage} index={0}>
        <span>Hello world</span>
      </MessageCardProvider>
    )
    fireEvent.doubleClick(container.querySelector('.message-card')!)
    expect(
      useChatStore.getState().workspaceSettings.channels.get('ch-1')?.replyMessageMemory
    ).toBeFalsy()

    // Bypass 2: mobile reaction sheet / addMessageReaction seam.
    expect(addMessageReaction(ownMessage, '🔥')).toBe(false)
    expect(emojiReaction).not.toHaveBeenCalled()

    // Bypass 3a: direct delete handler.
    const deleteHook = renderHook(() => useDeleteMessageHandler())
    await act(async () => {
      await deleteHook.result.current.deleteMessageHandler(ownMessage)
    })
    expect(deleteMessage).not.toHaveBeenCalled()

    // Bypass 3b: direct composer edit & comment submit.
    const composerEditor = {
      isDestroyed: false,
      isEmpty: false,
      getHTML: () => '<p>Updated</p>',
      getText: () => 'Updated',
      view: { dom: document.createElement('div') },
      commands: { setContent: jest.fn() },
      chain: () => ({
        setContent: () => ({ focus: () => ({ run: jest.fn() }) }),
        clearContent: () => ({ run: jest.fn(), focus: () => ({ run: jest.fn() }) })
      })
    }
    jest.mocked(useTiptapEditor).mockReturnValue(composerEditor as never)
    act(() => {
      useChatStore.getState().setEditMessageMemory('ch-1', ownMessage as never)
    })
    const contextSend = jest.fn().mockResolvedValue('sent')
    const editSubmitHook = renderHook(() =>
      useComposerSession({
        windowId: DOCKED_WINDOW_ID,
        channelId: 'ch-1',
        workspaceId: 'doc-1',
        user: { id: 'viewer-1' },
        contextSend,
        isMobile: false,
        editorRef: { current: null }
      })
    )
    await act(async () => {
      await editSubmitHook.result.current.submitMessage()
    })
    expect(updateMessage).not.toHaveBeenCalled()
    expect(sendCommentMessage).not.toHaveBeenCalled()
    expect(contextSend).not.toHaveBeenCalled()
  })
})
