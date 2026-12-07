jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn().mockResolvedValue('ok')
  }
}))

jest.mock('@components/chatroom/ChatroomContext', () => ({
  useChatroomContext: jest.fn(() => ({
    channelId: 'ch-1',
    variant: 'desktop',
    error: null,
    isChannelDataLoaded: true,
    isFeedReady: true,
    listRef: { current: null }
  }))
}))

jest.mock('@components/chatroom/components/MessageCard/components/common/UserReadStatus', () => ({
  UserReadStatus: () => null
}))

jest.mock(
  '@components/chatroom/components/MessageCard/components/MessageContextMenu/ContextMenuItems',
  () => ({
    __esModule: true,
    default: () => null
  })
)

jest.mock('./MessageHoverMenu', () => ({
  MessageHoverMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { TGroupedMsgRow } from '@types'
import type { ReactNode } from 'react'

import { DesktopMessageBody } from './DesktopMessageBody'
import { MobileMessageBody } from './MobileMessageBody'

function renderWithQuery(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
  const utils = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
  return {
    ...utils,
    rerenderWithQuery: (nextUi: ReactNode) =>
      utils.rerender(<QueryClientProvider client={queryClient}>{nextUi}</QueryClientProvider>)
  }
}

function makeGroupedMessage(overrides: Partial<TGroupedMsgRow> = {}): TGroupedMsgRow {
  return {
    id: 'msg-ai-1',
    channel_id: 'ch-1',
    user_id: 'user-1',
    content: 'Summary posted from assistant',
    html: '<p>Summary posted from assistant</p>',
    created_at: '2026-12-07T09:00:00.000Z',
    updated_at: '2026-12-07T09:00:00.000Z',
    deleted_at: null,
    edited_at: null,
    medias: null,
    metadata: null,
    reactions: null,
    reply_to_message_id: null,
    type: 'text',
    seq: 1,
    user_details: {
      id: 'user-1',
      username: 'alice',
      email: 'alice@example.com',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
      avatar_url: null,
      avatar_updated_at: null,
      display_name: 'Alice',
      full_name: 'Alice',
      status: 'ONLINE',
      user_details_json: null
    },
    isGroupStart: true,
    isGroupEnd: true,
    isNewGroupById: true,
    isOwner: false,
    ...overrides
  } as unknown as TGroupedMsgRow
}

describe('via AI chat message badge', () => {
  afterEach(() => {
    cleanup()
    jest.clearAllMocks()
  })

  it('renders via AI badge with sr-only Posted via AI on desktop when metadata.via_agent is true', () => {
    jest.mocked(useChatroomContext).mockReturnValue({
      channelId: 'ch-1',
      variant: 'desktop',
      error: null,
      isChannelDataLoaded: true,
      isFeedReady: true,
      listRef: { current: null }
    } as never)

    const { rerenderWithQuery } = renderWithQuery(
      <DesktopMessageBody
        index={0}
        grouped={makeGroupedMessage({ metadata: { via_agent: true } })}
      />
    )
    expect(screen.getByText('via AI')).toBeInTheDocument()
    expect(screen.getByText('Posted via AI')).toHaveClass('sr-only')

    // Compact continuation row also renders the badge once.
    rerenderWithQuery(
      <DesktopMessageBody
        index={1}
        grouped={makeGroupedMessage({ isGroupStart: false, metadata: { via_agent: true } })}
      />
    )
    expect(screen.getAllByText('via AI')).toHaveLength(1)
    expect(screen.getByText('Posted via AI')).toHaveClass('sr-only')

    // Regular message without via_agent renders no badge.
    rerenderWithQuery(
      <DesktopMessageBody index={2} grouped={makeGroupedMessage({ metadata: null })} />
    )
    expect(screen.queryByText('via AI')).not.toBeInTheDocument()
    expect(screen.queryByText('Posted via AI')).not.toBeInTheDocument()
  })

  it('renders via AI badge with sr-only Posted via AI on mobile only when metadata.via_agent is strictly true', () => {
    jest.mocked(useChatroomContext).mockReturnValue({
      channelId: 'ch-1',
      variant: 'mobile',
      error: null,
      isChannelDataLoaded: true,
      isFeedReady: true,
      listRef: { current: null }
    } as never)

    const { rerenderWithQuery } = renderWithQuery(
      <MobileMessageBody
        index={0}
        message={makeGroupedMessage({ metadata: { via_agent: true } })}
      />
    )
    expect(screen.getByText('via AI')).toBeInTheDocument()
    expect(screen.getByText('Posted via AI')).toHaveClass('sr-only')

    rerenderWithQuery(
      <MobileMessageBody
        index={1}
        message={makeGroupedMessage({ metadata: { via_agent: false } })}
      />
    )
    expect(screen.queryByText('via AI')).not.toBeInTheDocument()
    expect(screen.queryByText('Posted via AI')).not.toBeInTheDocument()
  })
})
