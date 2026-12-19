jest.mock('next/router', () => ({
  __esModule: true,
  default: {
    events: { on: jest.fn(), off: jest.fn() },
    push: jest.fn(),
    replace: jest.fn()
  },
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    reload: jest.fn(),
    asPath: '/locked-doc'
  })
}))

jest.mock('@utils/observability', () => ({
  captureError: jest.fn(),
  captureMessage: jest.fn()
}))

jest.mock('@utils/openInlineSignInDialog', () => ({
  openInlineSignInDialog: jest.fn()
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } }),
      getSession: async () => ({ data: { session: { access_token: 'tok-gate' } } })
    }
  }
}))

import PrivateDocumentGate from '@components/pages/document/components/PrivateDocumentGate'
import { PadPopoverSurfaceHost } from '@components/TipTap/PadPopoverSurfaceHost'
import { DocumentAccessWell } from '@components/TipTap/toolbar/desktop/DocumentAccessWell'
import { documentSettingsRows } from '@components/TipTap/toolbar/desktop/documentSettingsRows'
import { Popover } from '@components/ui/Popover'
import { useAuthStore, useStore } from '@stores'
import { onlineManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { DocumentAccessIndicator } from './DocumentAccessIndicator'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'

describe('DocumentAccessWell, header access chips, and Invite only gate copy', () => {
  const initialWorkspace = useStore.getState().settings

  afterEach(() => {
    cleanup()
    useStore.setState({ settings: initialWorkspace })
  })

  it('retires binary Private/Read-only switches, shows General access + Open Share, and keeps Follow on Invite only and Can view docs', () => {
    const onOpenShare = jest.fn()

    const inviteRows = documentSettingsRows({
      userId: OWNER_ID,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-1',
        ownerId: OWNER_ID,
        isPrivate: true,
        readOnly: false,
        generalAccess: 'invite',
        ownerProfile: { id: OWNER_ID, full_name: 'Alice Owner', display_name: 'Alice Owner' }
      }
    })
    expect(inviteRows.showFollow).toBe(true)

    const viewRows = documentSettingsRows({
      userId: OWNER_ID,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-1',
        ownerId: OWNER_ID,
        isPrivate: false,
        readOnly: true,
        generalAccess: 'view'
      }
    })
    expect(viewRows.showFollow).toBe(true)

    const commentRows = documentSettingsRows({
      userId: OWNER_ID,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-1',
        ownerId: OWNER_ID,
        isPrivate: false,
        readOnly: true,
        generalAccess: 'comment'
      }
    })
    expect(commentRows.showFollow).toBe(true)

    render(
      <>
        <Popover open={false} onOpenChange={(next) => next && onOpenShare()}>
          <PadPopoverSurfaceHost surface="share" />
        </Popover>
        <DocumentAccessWell
          rows={inviteRows}
          follow={{ checked: true, disabled: false, onChange: jest.fn() }}
        />
      </>
    )

    expect(screen.getByText('General access')).toBeInTheDocument()
    expect(screen.getByText('Invite only')).toBeInTheDocument()
    expect(screen.queryByText(/^Private$/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Read-only$/i)).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Follow/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Notification settings' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open Share' }))
    expect(onOpenShare).toHaveBeenCalledTimes(1)
  })

  it('renders clickable Invite only, Can comment, and Can view header chips with zero Private copy', () => {
    const onClick = jest.fn()

    useStore.setState((state) => ({
      settings: {
        ...state.settings,
        metadata: {
          ...state.settings.metadata,
          documentId: 'doc-1',
          isPrivate: true,
          generalAccess: 'invite'
        }
      }
    }))

    const { rerender } = render(<DocumentAccessIndicator onClick={onClick} />)

    const inviteBtn = screen.getByRole('button', { name: 'Invite only' })
    expect(screen.queryByText(/Private/i)).not.toBeInTheDocument()
    fireEvent.click(inviteBtn)
    expect(onClick).toHaveBeenCalledTimes(1)

    act(() => {
      useStore.setState((state) => ({
        settings: {
          ...state.settings,
          metadata: {
            ...state.settings.metadata,
            isPrivate: false,
            readOnly: true,
            generalAccess: 'comment'
          }
        }
      }))
    })

    rerender(<DocumentAccessIndicator onClick={onClick} />)
    expect(
      screen.getByRole('button', { name: 'Anyone with the link can comment' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite only' })).not.toBeInTheDocument()

    act(() => {
      useStore.setState((state) => ({
        settings: {
          ...state.settings,
          metadata: {
            ...state.settings.metadata,
            isPrivate: false,
            readOnly: true,
            generalAccess: 'view'
          }
        }
      }))
    })

    rerender(<DocumentAccessIndicator />)
    expect(screen.getByText('Anyone with the link can view')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('uses Invite only copy in PrivateDocumentGate for sign-in-required and access-denied', () => {
    const { rerender } = render(
      <PrivateDocumentGate variant="sign-in-required" slug="locked-doc" />
    )
    expect(screen.getByText('This document is Invite only')).toBeInTheDocument()
    expect(screen.queryByText(/private/i)).not.toBeInTheDocument()

    rerender(<PrivateDocumentGate variant="access-denied" slug="locked-doc" />)
    expect(screen.getByText('You don’t have access to this document')).toBeInTheDocument()
    expect(screen.getByText(/This document is Invite only\./)).toBeInTheDocument()
    expect(screen.queryByText(/private/i)).not.toBeInTheDocument()
  })

  it('submits slug-based access requests from PrivateDocumentGate and survives pending/cooldown SSR states (#830)', async () => {
    const realFetch = global.fetch
    const realRestUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api'
    onlineManager.setOnline(true)

    const requests: { url: string; method: string; body?: unknown }[] = []
    global.fetch = jest.fn(async (input, init) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      })
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { id: 'req-1', status: 'pending', requestedRole: 'edit' }
        })
      } as Response
    }) as unknown as typeof fetch

    try {
      const { rerender } = render(<PrivateDocumentGate variant="access-denied" slug="locked-doc" />)

      fireEvent.change(screen.getByLabelText('Message (optional)'), {
        target: { value: 'Need to update Q4 goals' }
      })
      fireEvent.click(screen.getByRole('button', { name: 'Request access' }))

      await waitFor(() => expect(screen.getByText(/Request sent\./)).toBeInTheDocument())
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/access-requests',
        method: 'POST',
        body: {
          slug: 'locked-doc',
          requestedRole: 'edit',
          message: 'Need to update Q4 goals'
        }
      })

      // SSR pending state survives reload
      rerender(<PrivateDocumentGate variant="access-denied" slug="locked-doc" hasPendingRequest />)
      expect(screen.getByText(/Request sent\./)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument()

      // Active 7-day decline cooldown blocks re-requesting
      const futureCooldown = new Date(Date.now() + 5 * 86_400_000).toISOString()
      rerender(
        <PrivateDocumentGate
          variant="access-denied"
          slug="locked-doc"
          hasPendingRequest={false}
          cooldownUntil={futureCooldown}
        />
      )
      expect(screen.getByText(/Your last request was declined\./)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Request access' })).not.toBeInTheDocument()
    } finally {
      global.fetch = realFetch
      process.env.NEXT_PUBLIC_RESTAPI_URL = realRestUrl
    }
  })

  it('shows Request edit access and Request sent on DocumentAccessIndicator for signed-in Can view readers (#830)', () => {
    const initialAuth = useAuthStore.getState()
    try {
      useAuthStore.setState({
        loading: false,
        profile: { id: '22222222-2222-4222-8222-222222222222' } as never,
        session: { id: '22222222-2222-4222-8222-222222222222', is_anonymous: false } as never
      })
      useStore.setState((state) => ({
        settings: {
          ...state.settings,
          metadata: {
            ...state.settings.metadata,
            documentId: 'doc-1',
            slug: 'read-only-doc',
            ownerId: OWNER_ID,
            isPrivate: false,
            readOnly: true,
            generalAccess: 'view',
            effectiveRole: 'view',
            myAccessRequest: null
          }
        }
      }))

      const { rerender } = render(<DocumentAccessIndicator />)
      expect(screen.getByRole('button', { name: 'Request edit access' })).toBeInTheDocument()

      act(() => {
        useStore.setState((state) => ({
          settings: {
            ...state.settings,
            metadata: {
              ...state.settings.metadata,
              myAccessRequest: { status: 'pending', requestedRole: 'edit', cooldownUntil: null }
            }
          }
        }))
      })
      rerender(<DocumentAccessIndicator />)
      expect(screen.getByText('Request sent')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Request edit access' })).not.toBeInTheDocument()
    } finally {
      cleanup()
      useAuthStore.setState(initialAuth)
    }
  })
})
