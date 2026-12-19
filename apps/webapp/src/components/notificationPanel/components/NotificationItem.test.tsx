jest.mock('@utils/supabase', () => ({
  supabaseClient: {}
}))

jest.mock('@hooks/useCopyToClipboard', () => ({
  __esModule: true,
  default: () => ({ copy: jest.fn(), copied: false })
}))

import { getNotificationKindSpec } from '@services/notifications'
import { cleanup, render, screen } from '@testing-library/react'
import type { TNotification } from '@types'

import { NotificationItem } from './NotificationItem'

describe('NotificationItem access_request copy (#830)', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders requested access copy and Review CTA without falling back to invitation copy', () => {
    const spec = getNotificationKindSpec('access_request')
    const notification: TNotification = {
      id: 'n-req-1',
      type: 'access_request',
      workspace_id: 'doc-1',
      channel_id: null,
      heading_id: null,
      readed_at: null,
      created_at: '2026-12-19T10:00:00Z',
      message_id: null,
      message_preview: 'Requested Can edit access',
      action_url: 'https://docs.plus/roadmap?share=requests',
      sender: {
        id: 'u-req',
        username: 'sam',
        display_name: 'Sam Requester',
        avatar_url: null,
        avatar_updated_at: null
      }
    }

    render(
      <NotificationItem
        notification={notification}
        context={{
          kind: spec,
          padSlug: 'roadmap',
          padTitle: 'Project Roadmap',
          headingTitle: null,
          copyUrl: 'https://docs.plus/roadmap?share=requests',
          canMuteHeading: false,
          canUnfollowDocument: false
        }}
        showPadContext
        onView={jest.fn()}
        onMarkAsRead={jest.fn()}
        onMarkAsUnread={jest.fn()}
      />
    )

    expect(screen.getByText('Sam Requester')).toBeInTheDocument()
    expect(screen.getByText('requested access to')).toBeInTheDocument()
    expect(screen.getByText('Project Roadmap')).toBeInTheDocument()
    expect(screen.queryByText(/invited you/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Access request' })).toBeInTheDocument()
  })

  it('renders approved access copy and Open CTA when action_url has no share=requests param', () => {
    const spec = getNotificationKindSpec('access_request')
    const notification: TNotification = {
      id: 'n-req-approved-1',
      type: 'access_request',
      workspace_id: 'doc-1',
      channel_id: null,
      heading_id: null,
      readed_at: null,
      created_at: '2026-12-19T10:05:00Z',
      message_id: null,
      message_preview: 'approved your Can edit access',
      action_url: 'https://docs.plus/roadmap',
      sender: {
        id: 'u-owner',
        username: 'alice',
        display_name: 'Alice Owner',
        avatar_url: null,
        avatar_updated_at: null
      }
    }

    render(
      <NotificationItem
        notification={notification}
        context={{
          kind: spec,
          padSlug: 'roadmap',
          padTitle: 'Project Roadmap',
          headingTitle: null,
          copyUrl: 'https://docs.plus/roadmap',
          canMuteHeading: false,
          canUnfollowDocument: false
        }}
        showPadContext
        onView={jest.fn()}
        onMarkAsRead={jest.fn()}
        onMarkAsUnread={jest.fn()}
      />
    )

    expect(screen.getByText('Alice Owner')).toBeInTheDocument()
    expect(screen.getByText('approved your access to')).toBeInTheDocument()
    expect(screen.queryByText(/requested access/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/invited you/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument()
  })
})
