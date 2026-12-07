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
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } })
    }
  }
}))

import PrivateDocumentGate from '@components/pages/document/components/PrivateDocumentGate'
import { DocumentAccessWell } from '@components/TipTap/toolbar/desktop/DocumentAccessWell'
import { documentSettingsRows } from '@components/TipTap/toolbar/desktop/documentSettingsRows'
import { shareOpenRequest } from '@components/TipTap/toolbar/desktop/popoverOpenRequest'
import { Popover } from '@components/ui/Popover'
import { useStore } from '@stores'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { PrivateIndicator, ReadOnlyIndicator } from './DocumentAccessChip'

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
          <shareOpenRequest.Listener />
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

    const { rerender } = render(
      <>
        <PrivateIndicator onClick={onClick} />
        <ReadOnlyIndicator onClick={onClick} />
      </>
    )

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

    rerender(
      <>
        <PrivateIndicator onClick={onClick} />
        <ReadOnlyIndicator onClick={onClick} />
      </>
    )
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

    rerender(
      <>
        <PrivateIndicator />
        <ReadOnlyIndicator />
      </>
    )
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
})
