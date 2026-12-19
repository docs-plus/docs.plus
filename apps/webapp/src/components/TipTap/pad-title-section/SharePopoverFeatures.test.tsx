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
      getSession: async () => ({ data: { session: { access_token: 'tok-share' } } })
    },
    getChannels: () => [],
    removeChannel: async () => 'ok'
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

const mockPadUrlGo = jest.fn()

jest.mock('@services/padUrl', () => ({
  padUrl: {
    link: jest.fn(
      (target?: { slug?: string }) => `https://docs.plus/${target?.slug ?? 'test-doc'}`
    ),
    go: (...args: unknown[]) => mockPadUrlGo(...args)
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

import * as toast from '@components/toast'
import { useAuthStore, useStore } from '@stores'
import { onlineManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'

import SharePopover from './SharePopover'
import {
  COLLAB_ID,
  installShareTestDomShims,
  makePeoplePayload as makeBasePeoplePayload,
  OWNER_ID,
  renderWithProviders,
  seedDoc as seedBaseDoc,
  seedUser
} from './testUtils/shareFixtures'
import type { DocumentSharingData } from './types'
import { buildLocalEndOfDayExpiryIso, formatGrantExpiryCountdown } from './utils/shareConfig'

const VISITOR_ID = '44444444-4444-4444-8444-444444444444'

installShareTestDomShims()

function seedFeatureDoc(overrides: Parameters<typeof seedBaseDoc>[0] = {}) {
  seedBaseDoc({
    documentId: 'doc-share-1',
    title: 'Project Roadmap',
    description: 'Q4 roadmap',
    isPrivate: false,
    generalAccess: 'edit',
    docClientId: 'public.doc-share-1',
    ...overrides
  })
}

function makeFeaturePeoplePayload(
  overrides: Partial<DocumentSharingData> = {}
): DocumentSharingData {
  return makeBasePeoplePayload({
    generalAccess: 'edit',
    grants: [
      {
        userId: COLLAB_ID,
        role: 'view',
        email: 'bob@example.com',
        profile: { id: COLLAB_ID, display_name: 'Bob Collab' },
        grantedBy: OWNER_ID,
        createdAt: '2026-12-01T12:00:00.000Z',
        effectiveRole: 'edit'
      }
    ],
    ...overrides
  })
}

const renderSharePopover = () =>
  renderWithProviders(<SharePopover onClose={jest.fn()} onPresentQr={jest.fn()} />)

describe('SharePopover feature suites (#619, #832, #830, #834)', () => {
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
    seedFeatureDoc()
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

  it('edits and undoes custom link name in Publish tab while keeping max one btn-primary (#619)', async () => {
    const requests: { url: string; method: string; body?: unknown }[] = []
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ url, method, body })
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({ success: true, data: makeFeaturePeoplePayload() })
        } as Response
      }
      if (url.includes('/slug/check')) {
        const name = new URL(url).searchParams.get('name') ?? ''
        const status = name === 'taken-doc' ? 'taken' : 'free'
        return {
          ok: true,
          json: async () => ({ success: true, data: { name, status } })
        } as Response
      }
      if (url.endsWith('/slug') && method === 'PUT') {
        const nextSlug = (body as { name: string }).name
        const prevSlug = useStore.getState().settings.metadata.slug
        return {
          ok: true,
          json: async () => ({ success: true, data: { slug: nextSlug, previousSlug: prevSlug } })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: {} }) } as Response
    }) as unknown as typeof fetch

    const { container } = renderSharePopover()
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))
    expect(screen.getByText('Old links keep working if you rename it.')).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Edit link name' }))
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

    const panel = screen.getByRole('tabpanel')
    const input = within(panel).getByRole('textbox', { name: 'Link name' })
    fireEvent.change(input, { target: { value: 'Taken_Doc' } })
    expect(input).toHaveValue('taken-doc')
    expect(within(panel).getByRole('status')).toHaveTextContent('Checking…')

    await waitFor(() =>
      expect(within(panel).getByRole('status')).toHaveTextContent('This name is taken.')
    )
    fireEvent.click(within(panel).getByRole('button', { name: 'Use taken-doc-2' }))
    expect(input).toHaveValue('taken-doc-2')

    await waitFor(() =>
      expect(within(panel).getByRole('status')).toHaveTextContent('This name is free.')
    )
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(mockPadUrlGo).toHaveBeenCalledWith({ kind: 'slugRenamed', slug: 'taken-doc-2' })
    )
    expect(requests).toContainEqual({
      url: 'http://rest.test/api/documents/doc-share-1/slug',
      method: 'PUT',
      body: { name: 'taken-doc-2' }
    })
    expect(useStore.getState().settings.metadata.slug).toBe('taken-doc-2')
    expect(screen.getByText('Renamed. docs.plus/test-doc still opens it.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() =>
      expect(mockPadUrlGo).toHaveBeenCalledWith({ kind: 'slugRenamed', slug: 'test-doc' })
    )
    expect(requests).toContainEqual({
      url: 'http://rest.test/api/documents/doc-share-1/slug',
      method: 'PUT',
      body: { name: 'test-doc' }
    })
  })

  it('toggles #832 export/visitor-copy settings and restores chat-banned users', async () => {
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
            data: makeFeaturePeoplePayload({
              disableViewerExport: false,
              allowVisitorCopy: true,
              chatBans: [
                {
                  userId: VISITOR_ID,
                  bannedBy: OWNER_ID,
                  createdAt: '2026-12-10T10:00:00.000Z',
                  profile: { id: VISITOR_ID, display_name: 'Vic Banned' }
                }
              ]
            })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({ success: true, data: body ?? { removed: true } })
      } as Response
    }) as unknown as typeof fetch

    renderSharePopover()
    await waitFor(() => expect(screen.getByText('Removed from chat · 1')).toBeInTheDocument())
    expect(screen.getByText('Vic Banned')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: `http://rest.test/api/documents/doc-share-1/chat-bans/${VISITOR_ID}`,
        method: 'DELETE',
        body: undefined
      })
    )

    // Toggle Allow visitors to make a copy on Publish tab.
    fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))
    const visitorCopyToggle = screen.getByRole('checkbox', {
      name: 'Allow visitors to make a copy'
    })
    expect(visitorCopyToggle).toBeChecked()
    fireEvent.click(visitorCopyToggle)
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/settings',
        method: 'PUT',
        body: { allowVisitorCopy: false }
      })
    )

    // Toggle disableViewerExport in Sharing settings.
    fireEvent.click(screen.getByRole('button', { name: 'Sharing settings' }))
    const exportToggle = screen.getByRole('checkbox', {
      name: 'Block export, print, and copy for Can view and Can comment'
    })
    expect(exportToggle).not.toBeChecked()
    fireEvent.click(exportToggle)
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/settings',
        method: 'PUT',
        body: { disableViewerExport: true }
      })
    )
  })

  it('reviews #830 access requests (inline single, 2+ drill-in, 409 Already handled) while preserving sole btn-primary', async () => {
    const requests: { url: string; method: string; body?: unknown }[] = []
    let returnConflictOnApprove = false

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
            data: makeFeaturePeoplePayload({
              accessRequests: [
                {
                  id: 'req-1',
                  requesterUserId: '55555555-5555-4555-8555-555555555555',
                  requestedRole: 'edit',
                  message: 'Please let me edit section 2',
                  createdAt: '2026-12-18T10:00:00.000Z',
                  profile: {
                    id: '55555555-5555-4555-8555-555555555555',
                    display_name: 'Sam Requester'
                  },
                  email: 'sam@example.com'
                }
              ]
            })
          })
        } as Response
      }
      if (returnConflictOnApprove && url.endsWith('/approve')) {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            success: false,
            error: { code: 'ALREADY_HANDLED', message: 'Already handled' }
          })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: { ok: true } }) } as Response
    }) as unknown as typeof fetch

    const first = renderSharePopover()
    await waitFor(() => expect(screen.getByText('Sam Requester')).toBeInTheDocument())
    expect(screen.getByText('Please let me edit section 2')).toBeInTheDocument()
    // P4: Approve is non-primary so Copy link stays the sole btn-primary
    expect(first.container.querySelectorAll('.btn-primary')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/access-requests/req-1/approve',
        method: 'POST',
        body: { role: 'edit' }
      })
    )

    // 409 conflict shows neutral "Already handled" info toast instead of error toast
    returnConflictOnApprove = true
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(toast.Info).toHaveBeenCalledWith('Already handled'))
    first.unmount()

    // 2+ pending requests render compact summary + Review drill-in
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
            data: makeFeaturePeoplePayload({
              accessRequests: [
                {
                  id: 'req-a',
                  requesterUserId: '55555555-5555-4555-8555-555555555555',
                  requestedRole: 'edit',
                  message: null,
                  createdAt: '2026-12-18T10:00:00.000Z',
                  profile: {
                    id: '55555555-5555-4555-8555-555555555555',
                    display_name: 'Sam Requester'
                  }
                },
                {
                  id: 'req-b',
                  requesterUserId: '66666666-6666-4666-8666-666666666666',
                  requestedRole: 'comment',
                  message: null,
                  createdAt: '2026-12-18T11:00:00.000Z',
                  profile: {
                    id: '66666666-6666-4666-8666-666666666666',
                    display_name: 'Pat Reviewer'
                  }
                }
              ]
            })
          })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: { ok: true } }) } as Response
    }) as unknown as typeof fetch

    const second = renderSharePopover()
    await waitFor(() => expect(screen.getByText('2 people requested access')).toBeInTheDocument())
    expect(second.container.querySelectorAll('.btn-primary')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByRole('heading', { name: 'Access requests' })).toBeInTheDocument()
    const declineButtons = screen.getAllByRole('button', { name: 'Decline' })
    fireEvent.click(declineButtons[0])
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/access-requests/req-a/decline',
        method: 'POST',
        body: {}
      })
    )
  })

  it('handles #834 ownership transfer (initiate, cancel, recipient accept) and custom grant expiration', async () => {
    const requests: { url: string; method: string; body?: unknown }[] = []
    const expiresIn5d = new Date(Date.now() + 5 * 86_400_000).toISOString()

    // Pure grant expiry helpers
    const fixedNow = new Date(2026, 11, 19, 10, 0, 0)
    expect(
      formatGrantExpiryCountdown(
        new Date(fixedNow.getTime() + 4 * 86_400_000).toISOString(),
        fixedNow
      )
    ).toBe('Expires in 4d')
    expect(
      formatGrantExpiryCountdown(new Date(fixedNow.getTime() - 1000).toISOString(), fixedNow)
    ).toBe('Expires today')
    expect(buildLocalEndOfDayExpiryIso('2026-12-20', fixedNow)).not.toBeNull()
    expect(buildLocalEndOfDayExpiryIso('2026-12-19', fixedNow)).toBeNull()
    expect(buildLocalEndOfDayExpiryIso('2028-01-01', fixedNow)).toBeNull()

    // 1. Owner starts transfer in Sharing settings, and sets grant expiration via collaborator dropdown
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
            data: makeFeaturePeoplePayload({ pendingTransfer: null })
          })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: { ok: true } }) } as Response
    }) as unknown as typeof fetch

    const ownerView = renderSharePopover()
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    // Open Bob's role dropdown and pick "Expires in 7 days"
    fireEvent.click(screen.getByRole('combobox', { name: 'Access level for Bob Collab' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Expires in 7 days' }))
    await waitFor(() =>
      expect(
        requests.some(
          (r) =>
            r.url === `http://rest.test/api/documents/doc-share-1/grants/${COLLAB_ID}` &&
            r.method === 'PATCH' &&
            typeof (r.body as { expiresAt?: unknown })?.expiresAt === 'string'
        )
      ).toBe(true)
    )

    // Open Sharing settings and initiate ownership transfer to Bob Collab
    fireEvent.click(screen.getByRole('button', { name: 'Sharing settings' }))
    expect(screen.getByRole('heading', { name: 'Transfer ownership' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send transfer request' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/ownership-transfer',
        method: 'POST',
        body: { targetUserId: COLLAB_ID }
      })
    )
    ownerView.unmount()

    // 2. Owner sees pending transfer banner and cancels it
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
            data: makeFeaturePeoplePayload({
              pendingTransfer: {
                id: 'tr-1',
                fromOwnerId: OWNER_ID,
                toUserId: COLLAB_ID,
                toEmail: 'bob@example.com',
                expiresAt: expiresIn5d,
                createdAt: '2026-12-19T00:00:00.000Z',
                toProfile: { id: COLLAB_ID, display_name: 'Bob Collab' }
              }
            })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({ success: true, data: { cancelled: true } })
      } as Response
    }) as unknown as typeof fetch

    const pendingOwnerView = renderSharePopover()
    await waitFor(() =>
      expect(screen.getByText(/Ownership transfer pending for/i)).toBeInTheDocument()
    )
    expect(pendingOwnerView.container.querySelectorAll('.btn-primary')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel transfer' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/ownership-transfer',
        method: 'DELETE',
        body: undefined
      })
    )
    pendingOwnerView.unmount()

    // 3. Target recipient sees Accept/Decline banner while keeping sole btn-primary
    seedUser(COLLAB_ID)
    seedFeatureDoc({ effectiveRole: 'edit', storedGrantRole: 'edit' })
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
            data: makeFeaturePeoplePayload({
              effectiveRole: 'edit',
              pendingTransfer: {
                id: 'tr-1',
                fromOwnerId: OWNER_ID,
                toUserId: COLLAB_ID,
                toEmail: 'bob@example.com',
                expiresAt: expiresIn5d,
                createdAt: '2026-12-19T00:00:00.000Z',
                fromOwnerProfile: { id: OWNER_ID, display_name: 'Alice Owner' },
                isRecipient: true
              }
            })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            status: 'accepted',
            documentId: 'doc-share-1',
            slug: 'test-doc',
            ownerId: COLLAB_ID
          }
        })
      } as Response
    }) as unknown as typeof fetch

    const recipientView = renderSharePopover()
    await waitFor(() =>
      expect(screen.getByText(/offered to transfer ownership to you/i)).toBeInTheDocument()
    )
    expect(recipientView.container.querySelectorAll('.btn-primary')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Accept ownership' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/ownership-transfer/accept',
        method: 'POST',
        body: {}
      })
    )
  })
})
