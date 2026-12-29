jest.mock('next/router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    asPath: '/test-doc',
    pathname: '/[...slugs]'
  })
}))

jest.mock('@utils/openInlineSignInDialog', () => ({
  openInlineSignInDialog: jest.fn()
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok-surface' } } })
    }
  }
}))

jest.mock('@components/toast', () => ({
  Info: jest.fn(),
  Warning: jest.fn(),
  Success: jest.fn(),
  Error: jest.fn(),
  Loading: jest.fn(() => 'toast-1')
}))

jest.mock('@utils/clipboard', () => ({
  copyToClipboard: jest.fn(async () => true)
}))

jest.mock('@services/padUrl', () => ({
  padUrl: {
    link: jest.fn(() => 'https://docs.plus/test-doc')
  }
}))

jest.mock('./PresentQrCode', () => ({
  InlineQrPreview: ({ value, onPresent }: { value: string; onPresent: () => void }) => (
    <button type="button" data-testid="mock-qr" data-value={value} onClick={onPresent}>
      Present QR
    </button>
  ),
  PresentQrCodeDialog: () => null
}))

import { useAuthStore, useStore } from '@stores'
import { onlineManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'

import ShareSheet from './ShareSheet'
import {
  COLLAB_ID,
  FULL_MEMBER_ID,
  futureIso,
  installShareTestDomShims,
  makeInviteLink,
  makePendingInvite,
  makePeoplePayload,
  OWNER_ID,
  renderWithProviders,
  seedDoc,
  seedUser
} from './testUtils/shareFixtures'
import { formatGrantExpiryCountdown, formatShortExpiryDate } from './utils/shareConfig'

installShareTestDomShims()

describe('ShareSheet overview and drill-in subviews', () => {
  const realFetch = global.fetch
  const realRestApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
  const initialAuth = useAuthStore.getState()
  const initialWorkspace = useStore.getState().settings

  beforeEach(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api'
    onlineManager.setOnline(true)
    jest.clearAllMocks()
    useStore.getState().closeDialog()
    seedUser(OWNER_ID)
    seedDoc()
  })

  afterEach(() => {
    cleanup()
    act(() => {
      onlineManager.setOnline(true)
      useStore.getState().closeDialog()
    })
    global.fetch = realFetch
    process.env.NEXT_PUBLIC_RESTAPI_URL = realRestApiUrl
    useAuthStore.setState(initialAuth)
    useStore.setState({ settings: initialWorkspace })
  })

  it('uses sticky Copy invite link as sole primary CTA on Invite only and drills cleanly into inviteLink, addPeople, and pendingDetail without duplicating email', async () => {
    seedUser(FULL_MEMBER_ID)
    seedDoc({
      generalAccess: 'invite',
      isPrivate: true,
      effectiveRole: 'full',
      storedGrantRole: 'full'
    })

    const requests: { url: string; method: string; body?: unknown }[] = []
    const activeLink = makeInviteLink({ role: 'edit' })
    const viewLink = makeInviteLink({
      id: 'link-view-1',
      role: 'view',
      url: 'https://docs.plus/invite#dpi_link-view-1.sig'
    })
    const pending = [makePendingInvite({ id: 'inv-m1', email: 'maya@example.com', role: 'view' })]
    const expiringGrantDate = '2027-01-15T00:00:00.000Z'

    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ url, method, body })
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: makePeoplePayload({
              effectiveRole: 'full',
              grants: [
                {
                  userId: COLLAB_ID,
                  role: 'comment',
                  email: 'bob@example.com',
                  profile: { id: COLLAB_ID, display_name: 'Bob Collab' },
                  grantedBy: OWNER_ID,
                  createdAt: '2026-12-01T12:00:00.000Z',
                  expiresAt: expiringGrantDate,
                  effectiveRole: 'comment'
                }
              ],
              inviteLinks: [activeLink, viewLink],
              pendingEmailInvites: pending
            })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: url.endsWith('/reset')
            ? makeInviteLink({ id: 'link-reset-m' })
            : {
                id: 'inv-m1',
                email: 'maya@example.com',
                role: body?.role ?? 'view',
                expiresAt: futureIso(14),
                revoked: true
              }
        })
      } as Response
    }) as unknown as typeof fetch

    const { container } = renderWithProviders(<ShareSheet />)

    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
    const expiryBadge = screen.getByText(formatGrantExpiryCountdown(expiringGrantDate))
    expect(expiryBadge).toBeInTheDocument()
    expect(expiryBadge).toHaveAttribute(
      'title',
      `Expires ${formatShortExpiryDate(expiringGrantDate)}`
    )
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Copy invite link' }).className).toContain(
      'btn-primary'
    )

    fireEvent.click(screen.getByRole('button', { name: /Anyone with this link can edit/i }))
    expect(screen.getByRole('heading', { name: 'Invite link' })).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(container.querySelectorAll('input')).toHaveLength(0)

    const roleGroup = screen.getByRole('radiogroup', { name: 'Invite link role' })
    expect(
      within(roleGroup)
        .getAllByRole('radio')
        .map((el) => el.textContent)
    ).toEqual(['Can edit', 'Can comment', 'Can view'])

    fireEvent.click(screen.getByRole('button', { name: 'Reset link' }))
    await waitFor(() =>
      expect(requests.some((r) => r.url.endsWith('/invite-links/edit/reset'))).toBe(true)
    )

    fireEvent.click(within(roleGroup).getByRole('radio', { name: 'Can view' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      screen.getByRole('button', { name: /Anyone with this link can view/i })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /maya@example\.com/i }))

    expect(screen.getByRole('heading', { name: 'maya@example.com' })).toBeInTheDocument()
    expect(screen.getAllByText('maya@example.com')).toHaveLength(1)
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Resend invite' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-invite-1/invites/email/inv-m1/resend',
        method: 'POST',
        body: undefined
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Cancel invite' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-invite-1/invites/email/inv-m1',
        method: 'DELETE',
        body: undefined
      })
    )

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Add people by email/i })).toBeInTheDocument()
    )
    fireEvent.click(screen.getByRole('button', { name: /Add people by email/i }))
    expect(screen.getByRole('heading', { name: 'Add people' })).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
  })

  it('routes ShareSheet personAccess and generalAccess -> switchInviteOnly drill-ins through the narrowed Share state', async () => {
    const RECENT_EDITOR_ID = '44444444-4444-4444-8444-444444444444'
    seedUser(OWNER_ID)
    seedDoc({
      generalAccess: 'edit',
      isPrivate: false,
      readOnly: false,
      effectiveRole: 'owner'
    })

    const requests: { url: string; method: string; body?: unknown }[] = []
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ url, method, body })
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: makePeoplePayload({
              generalAccess: 'edit',
              effectiveRole: 'owner',
              editors: [
                {
                  userId: RECENT_EDITOR_ID,
                  profile: { id: RECENT_EDITOR_ID, display_name: 'Eve Editor' },
                  lastEditAt: '2026-12-02T10:00:00.000Z',
                  isOwner: false
                }
              ]
            })
          })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: { ok: true } }) } as Response
    }) as unknown as typeof fetch

    renderWithProviders(<ShareSheet />)
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /Bob Collab/i }))
    expect(screen.getByRole('heading', { name: 'Bob Collab' })).toBeInTheDocument()

    // Mobile personAccess exposes expiration presets cleanly without nested dropdowns (#834)
    fireEvent.click(screen.getByRole('button', { name: '7 days' }))
    await waitFor(() =>
      expect(
        requests.some(
          (r) =>
            r.url === `http://rest.test/api/documents/doc-invite-1/grants/${COLLAB_ID}` &&
            r.method === 'PATCH' &&
            typeof (r.body as { expiresAt?: unknown })?.expiresAt === 'string'
        )
      ).toBe(true)
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Can edit' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: `http://rest.test/api/documents/doc-invite-1/grants/${COLLAB_ID}`,
        method: 'PATCH',
        body: { role: 'edit' }
      })
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Share “Design Spec”' })).toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: /Bob Collab/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove access…' }))
    const removeDialog = screen.getByRole('alertdialog')
    expect(within(removeDialog).getByText('Remove access?')).toBeInTheDocument()
    fireEvent.click(within(removeDialog).getByRole('button', { name: 'Remove access' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: `http://rest.test/api/documents/doc-invite-1/grants/${COLLAB_ID}`,
        method: 'DELETE',
        body: undefined
      })
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Share “Design Spec”' })).toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: /Anyone with the link can edit/i }))
    expect(screen.getByRole('heading', { name: 'General access' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Invite only/i }))
    expect(screen.getByRole('heading', { name: 'Switch to Invite only?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Invite only' }))

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-invite-1/invite-only',
        method: 'POST',
        body: {
          keep: [{ userId: RECENT_EDITOR_ID, role: 'edit' }],
          slug: 'test-doc'
        }
      })
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Share “Design Spec”' })).toBeInTheDocument()
    )
  })

  it('switches mobile ShareSheet footer from Copy invite link to Copy link (btn-primary) on the Publish tab for Invite-only docs', async () => {
    seedUser(OWNER_ID)
    seedDoc({
      generalAccess: 'invite',
      isPrivate: true,
      effectiveRole: 'owner',
      storedGrantRole: null
    })

    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: makePeoplePayload({
          generalAccess: 'invite',
          effectiveRole: 'owner'
        })
      })
    })) as unknown as typeof fetch

    const { container } = renderWithProviders(<ShareSheet />)
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    expect(screen.getByRole('button', { name: 'Copy invite link' }).className).toContain(
      'btn-primary'
    )

    fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))

    expect(screen.queryByRole('button', { name: 'Copy invite link' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy link' }).className).toContain('btn-primary')
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
  })

  it('renders mobile Publish tab with link strip, access badge, copy swap, and omits duplicate More options when footer Share is present', async () => {
    const shareDescriptor = Object.getOwnPropertyDescriptor(navigator, 'share')
    const nativeShareMock = jest.fn(async () => {})
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      writable: true,
      value: nativeShareMock
    })

    try {
      seedUser(COLLAB_ID)
      seedDoc({
        generalAccess: 'edit',
        isPrivate: false,
        effectiveRole: 'edit',
        storedGrantRole: 'edit'
      })

      global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: makePeoplePayload({
            generalAccess: 'edit',
            effectiveRole: 'edit'
          })
        })
      })) as unknown as typeof fetch

      const { container } = renderWithProviders(<ShareSheet />)
      await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

      fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))
      expect(screen.getByText('Can edit')).toBeInTheDocument()
      expect(screen.getByText('docs.plus/test-doc')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

      const copyBtn = screen.getByRole('button', { name: 'Copy link' })
      expect(copyBtn.querySelector('.swap')).toBeInTheDocument()
      fireEvent.click(copyBtn)
      await waitFor(() => expect(copyBtn.querySelector('.swap-active')).toBeInTheDocument())
    } finally {
      if (shareDescriptor) {
        Object.defineProperty(navigator, 'share', shareDescriptor)
      } else {
        delete (navigator as { share?: unknown }).share
      }
    }
  })
})
