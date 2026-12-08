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
      getSession: async () => ({ data: { session: { access_token: 'tok-invites' } } })
    }
  }
}))

jest.mock('@components/toast', () => ({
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

jest.mock('@services/notifications', () => ({
  useNotificationCounts: () => ({ workspace: { direct: 0, passive: 0 } })
}))

jest.mock('@components/pages/document/hooks/useFadeAfterFirstSync', () => ({
  useFadeAfterFirstSync: () => [false]
}))

jest.mock('@components/settings/hooks/useSettingsOpener', () => ({
  useSettingsOpener: () => ({ open: jest.fn(), takeover: { open: false, onOpenChange: jest.fn() } })
}))

jest.mock('@components/settings/SettingsTakeover', () => ({
  SettingsTakeover: () => null
}))

jest.mock('../DocTitle', () => ({
  __esModule: true,
  default: () => <span>DocTitle</span>
}))

jest.mock('./FilterBar', () => ({
  __esModule: true,
  default: () => null
}))

jest.mock('./PresentUsers', () => ({
  __esModule: true,
  default: () => null
}))

jest.mock('./ProviderSyncStatus', () => ({
  __esModule: true,
  default: () => null
}))

jest.mock('./PresentQrCode', () => ({
  InlineQrPreview: ({ value, onPresent }: { value: string; onPresent: () => void }) => (
    <button type="button" data-testid="mock-qr" data-value={value} onClick={onPresent}>
      Present QR
    </button>
  ),
  PresentQrCodeDialog: () => null
}))

import * as toast from '@components/toast'
import { GlobalDialog } from '@components/ui/GlobalDialog'
import { FloatingTree } from '@floating-ui/react'
import { useAuthStore, useStore } from '@stores'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { copyToClipboard } from '@utils/clipboard'

import PadTitle from './PadTitle'
import SharePopover from './SharePopover'
import ShareSheet from './ShareSheet'
import type { DocumentInviteLink, DocumentSharingData, PendingEmailInvite } from './types'
import { formatShortExpiryDate, getAllowedInviteLinkRoles } from './utils/shareConfig'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const COLLAB_ID = '22222222-2222-4222-8222-222222222222'
const FULL_MEMBER_ID = '33333333-3333-4333-8333-333333333333'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

const realMatches = Element.prototype.matches
Element.prototype.matches = function patchedMatches(selector: string) {
  if (
    selector === ':fullscreen' ||
    selector === ':modal' ||
    selector === ':popover-open' ||
    selector === ':open'
  ) {
    return false
  }
  return realMatches.call(this, selector)
}

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString()
}

function seedDoc(overrides: Record<string, unknown> = {}) {
  useStore.setState((state) => ({
    settings: {
      ...state.settings,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-invite-1',
        slug: 'test-doc',
        title: 'Design Spec',
        description: 'Specs',
        keywords: [],
        isPrivate: true,
        readOnly: false,
        generalAccess: 'invite',
        effectiveRole: 'owner',
        ownerId: OWNER_ID,
        ownerProfile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
        docClientId: 'public.doc-invite-1',
        ...overrides
      } as typeof state.settings.metadata
    }
  }))
}

function seedUser(userId: string | null) {
  useAuthStore.setState({
    loading: false,
    profileError: false,
    profile: userId ? ({ id: userId, display_name: 'Current User' } as never) : null,
    session: userId ? ({ id: userId } as never) : null
  })
}

function makeInviteLink(overrides: Partial<DocumentInviteLink> = {}): DocumentInviteLink {
  return {
    id: 'link-edit-1',
    role: 'edit',
    expiresAt: futureIso(7),
    url: 'https://docs.plus/invite#dpi_link-edit-1.sig',
    useCount: 0,
    ...overrides
  }
}

function makePendingInvite(overrides: Partial<PendingEmailInvite> = {}): PendingEmailInvite {
  return {
    id: 'inv-1',
    email: 'carol@example.com',
    role: 'edit',
    note: null,
    expiresAt: futureIso(14),
    createdAt: new Date().toISOString(),
    ...overrides
  }
}

function makePeoplePayload(overrides: Partial<DocumentSharingData> = {}): DocumentSharingData {
  return {
    lastEdit: null,
    editors: [],
    visitorCount: 0,
    grants: [
      {
        userId: COLLAB_ID,
        role: 'comment',
        email: 'bob@example.com',
        profile: { id: COLLAB_ID, display_name: 'Bob Collab' },
        grantedBy: OWNER_ID,
        createdAt: '2026-12-01T12:00:00.000Z',
        effectiveRole: 'comment'
      }
    ],
    generalAccess: 'invite',
    effectiveRole: 'owner',
    agentAccessPolicy: 'owner_only',
    inviteLinks: [],
    pendingEmailInvites: [],
    ...overrides
  }
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <FloatingTree>
        {ui}
        <GlobalDialog />
      </FloatingTree>
    </QueryClientProvider>
  )
  return { ...utils, queryClient }
}

describe('Share invites and chip composer', () => {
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

  describe('role-scoped invite link strip', () => {
    it('filters allowed invite link roles strictly above General access and never offers Full access', () => {
      expect(getAllowedInviteLinkRoles('invite').map((r) => r.value)).toEqual([
        'edit',
        'comment',
        'view'
      ])
      expect(getAllowedInviteLinkRoles('view').map((r) => r.value)).toEqual(['edit', 'comment'])
      expect(getAllowedInviteLinkRoles('comment').map((r) => r.value)).toEqual(['edit'])
      expect(getAllowedInviteLinkRoles('edit')).toEqual([])
    })

    it('renders compact Invite link strip on Invite only with sole primary CTA, 1/7/30d expiry, Reset link, and no masked URL input', async () => {
      const requests: { url: string; method: string; body?: unknown }[] = []
      const activeEditLink = makeInviteLink()
      let currentLinks: DocumentInviteLink[] = []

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
              data: makePeoplePayload({ inviteLinks: currentLinks })
            })
          } as Response
        }
        if (url.endsWith('/invite-links') && method === 'POST') {
          const created = makeInviteLink({
            role: body.role,
            expiresAt: futureIso(body.expiryDays ?? 7)
          })
          currentLinks = [created]
          return { ok: true, json: async () => ({ success: true, data: created }) } as Response
        }
        if (url.includes('/invite-links/') && method === 'PATCH') {
          const updated = { ...activeEditLink, expiresAt: futureIso(body.expiryDays) }
          currentLinks = [updated]
          return { ok: true, json: async () => ({ success: true, data: updated }) } as Response
        }
        if (url.endsWith('/reset') && method === 'POST') {
          const resetLink = makeInviteLink({
            id: 'link-edit-2',
            url: 'https://docs.plus/invite#dpi_link-edit-2.sig2'
          })
          currentLinks = [resetLink]
          return { ok: true, json: async () => ({ success: true, data: resetLink }) } as Response
        }
        return { ok: true, json: async () => ({ success: true, data: {} }) } as Response
      }) as unknown as typeof fetch

      const { container } = renderWithProviders(
        <SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />
      )

      await waitFor(() =>
        expect(screen.getByText(/Anyone with this link can edit/i)).toBeInTheDocument()
      )
      // Direction C P4: Copy invite link is the sole btn-primary; zero URL input fields exist.
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
      expect(container.querySelectorAll('input')).toHaveLength(0)

      // Clicking Copy invite link creates default (edit, 7d) and copies URL to clipboard.
      fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invite-links',
          method: 'POST',
          body: { role: 'edit', expiryDays: 7 }
        })
      )
      await waitFor(() =>
        expect(copyToClipboard).toHaveBeenCalledWith('https://docs.plus/invite#dpi_link-edit-1.sig')
      )

      // Expand Edit disclosure: role options exclude Full access; expiry pills patch; Reset link resets.
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      expect(container.querySelectorAll('input')).toHaveLength(0)

      fireEvent.click(screen.getByRole('combobox', { name: 'Invite link role' }))
      const listbox = screen.getByRole('listbox')
      const optionLabels = within(listbox)
        .getAllByRole('option')
        .map((el) => el.textContent)
      expect(optionLabels).toEqual(['Can edit', 'Can comment', 'Can view'])
      expect(optionLabels).not.toContain('Full access')
      fireEvent.click(within(listbox).getByRole('option', { name: 'Can edit' }))

      // Change expiry to 30 days via PATCH.
      fireEvent.click(screen.getByRole('radio', { name: '30 days' }))
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invite-links/edit',
          method: 'PATCH',
          body: { expiryDays: 30 }
        })
      )

      // Reset link calls POST .../reset.
      fireEvent.click(screen.getByRole('button', { name: 'Reset link' }))
      await waitFor(() =>
        expect(
          requests.some((r) => r.url.endsWith('/invite-links/edit/reset') && r.method === 'POST')
        ).toBe(true)
      )
    })

    it('shows collapsed higher-access trigger on public Can view, filters role options above floor, and hides section on Can edit', async () => {
      seedDoc({ generalAccess: 'view', isPrivate: false, readOnly: true })
      global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: makePeoplePayload({ generalAccess: 'view', inviteLinks: [] })
        })
      })) as unknown as typeof fetch

      const { container, unmount } = renderWithProviders(
        <SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />
      )

      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: /Create invite link for higher access/i })
        ).toBeInTheDocument()
      )
      // Footer Copy link holds the sole btn-primary on public docs.
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: /Create invite link for higher access/i }))
      // Expanding invite link controls on a public doc must keep max one btn-primary.
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Copy invite link' }).className).not.toContain(
        'btn-primary'
      )

      fireEvent.click(screen.getByRole('combobox', { name: 'Invite link role' }))
      const listbox = screen.getByRole('listbox')
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((el) => el.textContent)
      ).toEqual(['Can edit', 'Can comment'])

      unmount()

      // On public Can edit docs, no higher invite link role exists so the section is hidden.
      seedDoc({ generalAccess: 'edit', isPrivate: false, readOnly: false })
      global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: makePeoplePayload({ generalAccess: 'edit', inviteLinks: [] })
        })
      })) as unknown as typeof fetch

      renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)
      await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
      expect(screen.queryByRole('heading', { name: 'Invite link' })).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /Create invite link for higher access/i })
      ).not.toBeInTheDocument()
    })

    it('wires Copy invite link in desktop PadTitle quick menu and fetches current links first on cold cache', async () => {
      const createdLink = makeInviteLink({ url: 'https://docs.plus/invite#dpi_quick.sig' })
      const requests: { url: string; method: string; body?: unknown }[] = []
      global.fetch = jest.fn(async (input, init) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        requests.push({ url, method, body })
        if (url.endsWith('/people')) {
          return {
            ok: true,
            json: async () => ({ success: true, data: makePeoplePayload({ inviteLinks: [] }) })
          } as Response
        }
        return { ok: true, json: async () => ({ success: true, data: createdLink }) } as Response
      }) as unknown as typeof fetch

      renderWithProviders(<PadTitle />)

      fireEvent.click(screen.getByRole('button', { name: 'More share options' }))
      const copyInviteItem = await screen.findByRole('menuitem', { name: 'Copy invite link' })
      fireEvent.click(copyInviteItem)

      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/people',
          method: 'GET',
          body: undefined
        })
      )
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invite-links',
          method: 'POST',
          body: { role: 'edit', expiryDays: 7 }
        })
      )
      await waitFor(() =>
        expect(copyToClipboard).toHaveBeenCalledWith('https://docs.plus/invite#dpi_quick.sig')
      )
    })

    it('reuses existing lower-role or custom-expiry links on cold cache without overwriting or minting edit, and aborts on fetch failure', async () => {
      const existingViewLink = makeInviteLink({
        id: 'link-view-30d',
        role: 'view',
        expiresAt: futureIso(30),
        url: 'https://docs.plus/invite#dpi_view30d.sig'
      })
      const postSpy = jest.fn()
      global.fetch = jest.fn(async (input, init) => {
        const url = String(input)
        if (url.endsWith('/people')) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: makePeoplePayload({ inviteLinks: [existingViewLink] })
            })
          } as Response
        }
        postSpy(url, init?.method)
        return { ok: true, json: async () => ({ success: true, data: {} }) } as Response
      }) as unknown as typeof fetch

      const { unmount } = renderWithProviders(<PadTitle />)
      fireEvent.click(screen.getByRole('button', { name: 'More share options' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy invite link' }))

      await waitFor(() =>
        expect(copyToClipboard).toHaveBeenCalledWith('https://docs.plus/invite#dpi_view30d.sig')
      )
      expect(postSpy).not.toHaveBeenCalled()

      // When GET /people fails on cold cache, abort fail-closed with zero POST /invite-links.
      unmount()
      global.fetch = jest.fn(async (input, init) => {
        const url = String(input)
        if (url.endsWith('/people')) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ success: false, error: { message: 'Service unavailable' } })
          } as Response
        }
        postSpy(url, init?.method)
        return { ok: true, json: async () => ({ success: true, data: {} }) } as Response
      }) as unknown as typeof fetch

      renderWithProviders(<PadTitle />)
      fireEvent.click(screen.getByRole('button', { name: 'More share options' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy invite link' }))

      await waitFor(() => expect(toast.Error).toHaveBeenCalledWith('Service unavailable'))
      expect(postSpy).not.toHaveBeenCalled()
    })

    it('reuses existing lower-role link instead of minting edit when Copy invite link is clicked while SharePopover people query is still loading', async () => {
      const existingViewLink = makeInviteLink({
        id: 'link-view-cold-popover',
        role: 'view',
        expiresAt: futureIso(30),
        url: 'https://docs.plus/invite#dpi_cold_popover_view.sig'
      })
      const postSpy = jest.fn()
      let resolvePeople!: (res: Response) => void
      const peopleResponse = new Promise<Response>((resolve) => {
        resolvePeople = resolve
      })

      global.fetch = jest.fn((input, init) => {
        const url = String(input)
        if (url.endsWith('/people')) {
          return peopleResponse
        }
        postSpy(url, init?.method, init?.body)
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: {} })
        } as Response)
      }) as unknown as typeof fetch

      renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)

      // Click Copy invite link immediately while peopleQuery is still loading (`inviteLinks === undefined`).
      fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))

      resolvePeople({
        ok: true,
        json: async () => ({
          success: true,
          data: makePeoplePayload({ inviteLinks: [existingViewLink] })
        })
      } as Response)

      await waitFor(() =>
        expect(copyToClipboard).toHaveBeenCalledWith(
          'https://docs.plus/invite#dpi_cold_popover_view.sig'
        )
      )
      expect(postSpy).not.toHaveBeenCalled()
    })
  })

  describe('two-stage Add people email chip composer', () => {
    it('supports Enter, comma, Backspace, invalid email highlight, 10-chip cap, and Send invite payload', async () => {
      const requests: { url: string; method: string; body?: unknown }[] = []
      global.fetch = jest.fn(async (input, init) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        const body = init?.body ? JSON.parse(String(init.body)) : undefined
        requests.push({ url, method, body })
        if (url.endsWith('/people')) {
          return {
            ok: true,
            json: async () => ({ success: true, data: makePeoplePayload() })
          } as Response
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              results: [
                { email: 'dana@example.com', status: 'granted', role: 'comment' },
                {
                  email: 'erin@example.com',
                  status: 'invited',
                  role: 'comment',
                  inviteId: 'inv-2'
                },
                { email: 'blocked@example.com', status: 'suppressed' }
              ]
            }
          })
        } as Response
      }) as unknown as typeof fetch

      const { container } = renderWithProviders(
        <SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />
      )

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Add people by email/i })).toBeInTheDocument()
      )
      fireEvent.click(screen.getByRole('button', { name: /Add people by email/i }))

      expect(screen.getByRole('heading', { name: 'Add people' })).toBeInTheDocument()
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

      const input = screen.getByLabelText('Email addresses')

      // Commit with Enter and comma.
      fireEvent.change(input, { target: { value: 'dana@example.com' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.change(input, { target: { value: 'erin@example.com' } })
      fireEvent.keyDown(input, { key: ',' })

      // Commit an invalid email -> highlighted with badge-error and blocks Send invite.
      fireEvent.change(input, { target: { value: 'not-an-email' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      const chips = screen.getAllByTestId('email-chip')
      expect(chips).toHaveLength(3)
      expect(chips[2]).toHaveAttribute('data-invalid', 'true')
      expect(chips[2].className).toContain('badge-error')
      expect(screen.getByRole('button', { name: 'Send invite' })).toBeDisabled()

      // Backspace on empty input pops the invalid chip.
      fireEvent.keyDown(input, { key: 'Backspace' })
      expect(screen.getAllByTestId('email-chip')).toHaveLength(2)
      expect(screen.getByRole('button', { name: 'Send invite' })).toBeEnabled()

      // Enforce 10-chip cap on paste.
      const twelveEmails = Array.from({ length: 12 }, (_, idx) => `u${idx + 1}@example.com`).join(
        ', '
      )
      fireEvent.paste(input, {
        clipboardData: { getData: () => twelveEmails }
      })
      expect(screen.getAllByTestId('email-chip')).toHaveLength(10)
      expect(screen.getByText('You can invite up to 10 people at a time.')).toBeInTheDocument()

      // Remove extra chips back to 3 emails, set role/note/notify, and submit.
      for (let i = 0; i < 8; i++) {
        fireEvent.keyDown(input, { key: 'Backspace' })
      }
      fireEvent.change(input, { target: { value: 'blocked@example.com' } })
      fireEvent.keyDown(input, { key: 'Enter' })

      fireEvent.click(screen.getByRole('combobox', { name: 'Access level' }))
      fireEvent.click(screen.getByRole('option', { name: 'Can comment' }))

      fireEvent.change(screen.getByLabelText('Message (optional)'), {
        target: { value: 'Please review section 2' }
      })

      const notifyCheckbox = screen.getByRole('checkbox', { name: 'Notify people by email' })
      expect(notifyCheckbox).toBeChecked()
      fireEvent.click(notifyCheckbox)
      expect(notifyCheckbox).not.toBeChecked()

      fireEvent.click(screen.getByRole('button', { name: 'Send invite' }))

      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invites/email',
          method: 'POST',
          body: {
            emails: ['dana@example.com', 'erin@example.com', 'blocked@example.com'],
            role: 'comment',
            note: 'Please review section 2',
            notify: false
          }
        })
      )
      await waitFor(() =>
        expect(toast.Warning).toHaveBeenCalledWith(
          'Added 1 person and Invited 1 person. 1 could not be emailed (blocked@example.com).'
        )
      )
    })

    it('fails fast offline without sending invite requests', async () => {
      const mutationSpy = jest.fn()
      global.fetch = jest.fn(async (input, init) => {
        const url = String(input)
        if (url.endsWith('/people')) {
          return {
            ok: true,
            json: async () => ({ success: true, data: makePeoplePayload() })
          } as Response
        }
        mutationSpy(url, init?.method)
        return { ok: true, json: async () => ({ success: true, data: {} }) } as Response
      }) as unknown as typeof fetch

      renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Add people by email/i })).toBeInTheDocument()
      )

      act(() => {
        onlineManager.setOnline(false)
      })

      fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
      expect(toast.Error).toHaveBeenCalledWith('You are offline. This change was not saved.')
      expect(mutationSpy).not.toHaveBeenCalled()
    })
  })

  describe('manager-only Pending rows', () => {
    it('excludes Pending rows from People with access count and lets managers change role, resend, and cancel', async () => {
      const requests: { url: string; method: string; body?: unknown }[] = []
      const pending = [
        makePendingInvite({ id: 'inv-1', email: 'carol@example.com', role: 'edit' }),
        makePendingInvite({ id: 'inv-2', email: 'frank@example.com', role: 'view' })
      ]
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
              data: makePeoplePayload({ pendingEmailInvites: pending })
            })
          } as Response
        }
        if (method === 'DELETE') {
          return {
            ok: true,
            json: async () => ({ success: true, data: { revoked: true } })
          } as Response
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              id: 'inv-1',
              email: 'carol@example.com',
              role: body?.role ?? 'edit',
              expiresAt: futureIso(14)
            }
          })
        } as Response
      }) as unknown as typeof fetch

      renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)

      // Owner + 1 active grant = 2 (NEVER 4 even with 2 pending email invites).
      await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
      expect(screen.getByText('carol@example.com')).toBeInTheDocument()
      expect(screen.getAllByText('Pending')).toHaveLength(2)

      // Update role via PATCH.
      fireEvent.click(screen.getByRole('combobox', { name: 'Access level for carol@example.com' }))
      fireEvent.click(screen.getByRole('option', { name: 'Can comment' }))
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invites/email/inv-1',
          method: 'PATCH',
          body: { role: 'comment' }
        })
      )

      // Resend invite via POST .../resend.
      fireEvent.click(screen.getByRole('button', { name: 'Resend invite to carol@example.com' }))
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invites/email/inv-1/resend',
          method: 'POST',
          body: undefined
        })
      )

      // Cancel invite via DELETE.
      fireEvent.click(screen.getByRole('button', { name: 'Cancel invite for carol@example.com' }))
      await waitFor(() =>
        expect(requests).toContainEqual({
          url: 'http://rest.test/api/documents/doc-invite-1/invites/email/inv-1',
          method: 'DELETE',
          body: undefined
        })
      )
    })

    it('hides Add people, Invite link, and Pending rows from non-managers', async () => {
      seedUser(COLLAB_ID)
      seedDoc({
        generalAccess: 'invite',
        isPrivate: true,
        effectiveRole: 'edit',
        storedGrantRole: 'edit'
      })
      global.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          data: makePeoplePayload({
            effectiveRole: 'edit',
            pendingEmailInvites: [makePendingInvite()],
            inviteLinks: [makeInviteLink()]
          })
        })
      })) as unknown as typeof fetch

      renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)

      await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
      expect(screen.queryByRole('button', { name: /Add people by email/i })).not.toBeInTheDocument()
      expect(screen.queryByText('carol@example.com')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Copy invite link' })).not.toBeInTheDocument()
    })
  })

  describe('mobile ShareSheet inviteLink, addPeople, and pendingDetail subviews', () => {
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

      // Overview: People with access count excludes pending invites; grant expiry badge renders on mobile too; sticky Copy invite link is sole btn-primary.
      await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
      expect(
        screen.getByText(`Expires ${formatShortExpiryDate(expiringGrantDate)}`)
      ).toBeInTheDocument()
      expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Copy invite link' }).className).toContain(
        'btn-primary'
      )

      // Drill into inviteLink subview: radio cards strictly exclude Full access; expiry + Reset work; sole btn-primary.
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

      // Select Can view, navigate Back, and verify overview preserves the selected role.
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

      // Returns to overview after cancel; drill into addPeople and check sole btn-primary.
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

      // Drill into personAccess, change Bob Collab to Can edit, and confirm return to overview.
      fireEvent.click(screen.getByRole('button', { name: /Bob Collab/i }))
      expect(screen.getByRole('heading', { name: 'Bob Collab' })).toBeInTheDocument()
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

      // Drill into personAccess again and confirm Remove access... sends DELETE.
      fireEvent.click(screen.getByRole('button', { name: /Bob Collab/i }))
      fireEvent.click(screen.getByRole('button', { name: 'Remove access…' }))
      const removeDialog = screen
        .getByText('Remove access?')
        .closest('[role="alertdialog"]') as HTMLElement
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

      // Drill into General access -> Invite only -> switchInviteOnly and confirm keep list + slug.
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
  })
})
