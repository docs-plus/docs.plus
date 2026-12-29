const mockRouterPush = jest.fn()

jest.mock('next/router', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: jest.fn(),
    asPath: '/test-doc',
    pathname: '/[...slugs]'
  })
}))

jest.mock('@utils/documentAccessLifecycle', () => ({
  leaveOpenDocument: jest.fn(
    async ({
      isInviteOnly,
      revokeGrant
    }: {
      documentId: string
      isInviteOnly?: boolean
      revokeGrant: () => Promise<void>
    }) => {
      await revokeGrant()
      return { wasOpen: true, lostOpenAccess: Boolean(isInviteOnly) }
    }
  )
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

jest.mock('@services/padUrl', () => ({
  padUrl: {
    link: jest.fn((target?: { slug?: string }) => `https://docs.plus/${target?.slug ?? 'test-doc'}`)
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

import { makeDocumentsKey } from '@components/settings/documentsQueryKey'
import * as toast from '@components/toast'
import { GlobalDialog } from '@components/ui/GlobalDialog'
import { Popover, PopoverContent, PopoverTrigger } from '@components/ui/Popover'
import { FloatingTree } from '@floating-ui/react'
import { useAuthStore, useStore } from '@stores'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { copyToClipboard } from '@utils/clipboard'
import { leaveOpenDocument } from '@utils/documentAccessLifecycle'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

import SharePopover from './SharePopover'
import type { DocumentSharingData } from './types'

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const COLLAB_ID = '22222222-2222-4222-8222-222222222222'
const EDITOR_ID = '33333333-3333-4333-8333-333333333333'
const VISITOR_ID = '44444444-4444-4444-8444-444444444444'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

// jsdom 26 + nwsapi 2.2.27 infinitely recurses on `Element.matches(':fullscreen')` called by
// Floating UI's `isTopLayer` check, burning ~6s per computePosition until stack overflow.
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

function seedDoc(overrides: Record<string, unknown> = {}) {
  useStore.setState((state) => ({
    settings: {
      ...state.settings,
      isAuthServiceAvailable: true,
      metadata: {
        documentId: 'doc-share-1',
        slug: 'test-doc',
        title: 'Project Roadmap',
        description: 'Q4 roadmap',
        keywords: [],
        isPrivate: false,
        readOnly: false,
        generalAccess: 'edit',
        effectiveRole: 'owner',
        ownerId: OWNER_ID,
        ownerProfile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
        docClientId: 'public.doc-share-1',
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

function makePeoplePayload(overrides: Partial<DocumentSharingData> = {}): DocumentSharingData {
  return {
    lastEdit: null,
    editors: [
      {
        userId: OWNER_ID,
        profile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
        lastEditAt: '2026-12-01T10:00:00.000Z',
        isOwner: true
      },
      {
        userId: EDITOR_ID,
        profile: { id: EDITOR_ID, display_name: 'Eve RecentEditor' },
        lastEditAt: '2026-12-02T10:00:00.000Z',
        isOwner: false
      }
    ],
    visitorCount: 1,
    visitors: [
      {
        userId: VISITOR_ID,
        profile: { id: VISITOR_ID, display_name: 'Vic RecentVisitor' },
        lastSeenAt: '2026-12-03T10:00:00.000Z'
      }
    ],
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
    generalAccess: 'edit',
    effectiveRole: 'owner',
    agentAccessPolicy: 'owner_only',
    ...overrides
  }
}

function renderSharePopover(args?: {
  onClose?: jest.Mock
  onPresentQr?: jest.Mock
  wrapInPopover?: boolean
}) {
  const onClose = args?.onClose ?? jest.fn()
  const onPresentQr = args?.onPresentQr ?? jest.fn()
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })

  const inner = <SharePopover onClose={onClose} onPresentQr={onPresentQr} />

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <FloatingTree>
        {args?.wrapInPopover ? (
          <Popover open onOpenChange={(next) => !next && onClose()}>
            <PopoverTrigger asChild>
              <button type="button">Trigger</button>
            </PopoverTrigger>
            <PopoverContent>{inner}</PopoverContent>
          </Popover>
        ) : (
          inner
        )}
        <GlobalDialog />
      </FloatingTree>
    </QueryClientProvider>
  )

  return { ...utils, onClose, onPresentQr, queryClient }
}

describe('SharePopover', () => {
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

  it('renders Share and Publish tabs, enforces max one btn-primary, and shows link-floor override and Copy emails', async () => {
    const payload = makePeoplePayload()
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: payload })
    })) as unknown as typeof fetch

    const { container, onPresentQr, onClose } = renderSharePopover()

    expect(screen.getByRole('heading', { name: 'Share “Project Roadmap”' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Share' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Publish' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sharing settings' })).toBeInTheDocument()

    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
    expect(screen.getByText('Owner')).toBeInTheDocument()
    expect(screen.getByText('Currently Can edit (from General access)')).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Copy emails' }))
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith('bob@example.com'))

    // Switch to Publish tab and open lifted Present QR dialog.
    fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))
    expect(screen.getByText('Send link to…')).toBeInTheDocument()
    expect(screen.getByText('Can edit')).toBeInTheDocument()
    expect(screen.getByText('docs.plus/test-doc')).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

    const copyBtn = screen.getByRole('button', { name: 'Copy link' })
    expect(copyBtn.querySelector('.swap')).toBeInTheDocument()
    fireEvent.click(copyBtn)
    await waitFor(() => expect(copyBtn.querySelector('.swap-active')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Present full screen' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onPresentQr).toHaveBeenCalledTimes(1)
  })

  it('updates collaborator role via PATCH and confirms Remove access via DELETE', async () => {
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
      return { ok: true, json: async () => ({ success: true, data: { ok: true } }) } as Response
    }) as unknown as typeof fetch

    renderSharePopover({ wrapInPopover: true })

    expect(screen.getByRole('dialog', { name: 'Share “Project Roadmap”' })).toBeInTheDocument()

    await waitFor(() => expect(screen.getByText('Bob Collab')).toBeInTheDocument())
    const roleSelect = screen.getByRole('combobox', { name: 'Access level for Bob Collab' })
    fireEvent.click(roleSelect)
    const listbox = screen.getByRole('listbox')
    expect(listbox.className).toContain('z-[60]')

    fireEvent.click(within(listbox).getByRole('option', { name: 'Can comment' }))
    await waitFor(() =>
      expect(requests).toContainEqual({
        url: `http://rest.test/api/documents/doc-share-1/grants/${COLLAB_ID}`,
        method: 'PATCH',
        body: { role: 'comment' }
      })
    )

    // Choose Remove access... -> opens confirm dialog -> sends DELETE.
    fireEvent.click(roleSelect)
    fireEvent.click(screen.getByRole('option', { name: 'Remove access…' }))

    expect(screen.getByText('Remove access?')).toBeInTheDocument()
    const removeDialog = screen
      .getByText('Remove access?')
      .closest('[role="alertdialog"]') as HTMLElement
    expect(removeDialog).toBeTruthy()
    fireEvent.click(within(removeDialog).getByRole('button', { name: 'Remove access' }))

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: `http://rest.test/api/documents/doc-share-1/grants/${COLLAB_ID}`,
        method: 'DELETE',
        body: undefined
      })
    )
  })

  it('opens Switch to Invite only? with default recent group choices and posts keep list + slug', async () => {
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
            documentId: 'doc-share-1',
            generalAccess: 'invite',
            isPrivate: true,
            readOnly: false
          }
        })
      } as Response
    }) as unknown as typeof fetch

    renderSharePopover()
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    const generalSelect = screen.getByRole('combobox', { name: 'General access' })
    fireEvent.click(generalSelect)
    fireEvent.click(screen.getByRole('option', { name: 'Invite only' }))

    expect(screen.getByText('Switch to Invite only?')).toBeInTheDocument()
    expect(screen.getByText('Recent editors (1)')).toBeInTheDocument()
    expect(screen.getByText('Recent visitors (1)')).toBeInTheDocument()

    // Nested Select inside GlobalDialog inherits z-[60] via Dialog FloatingNode.
    const recentEditorsSelect = screen.getByRole('combobox', { name: 'Recent editors' })
    fireEvent.click(recentEditorsSelect)
    expect(screen.getByRole('listbox').className).toContain('z-[60]')
    fireEvent.keyDown(recentEditorsSelect, { key: 'Escape' })

    // Confirm with defaults: recent editors kept as 'edit', recent visitors removed.
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Invite only' }))

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/invite-only',
        method: 'POST',
        body: {
          keep: [{ userId: EDITOR_ID, role: 'edit' }],
          slug: 'test-doc'
        }
      })
    )
  })

  it('opens Make public? when widening from Invite only and sends PUT /general-access with slug', async () => {
    seedDoc({ generalAccess: 'invite', isPrivate: true })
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
            data: makePeoplePayload({ generalAccess: 'invite' })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            documentId: 'doc-share-1',
            generalAccess: 'view',
            isPrivate: false,
            readOnly: true
          }
        })
      } as Response
    }) as unknown as typeof fetch

    const { container } = renderSharePopover()
    await waitFor(() =>
      expect(screen.getByText('Only people with access can open this link.')).toBeInTheDocument()
    )
    // On Invite only for managers, Copy invite link holds the sole btn-primary and Copy link is secondary.
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Copy invite link' }).className).toContain(
      'btn-primary'
    )
    expect(screen.getByRole('button', { name: 'Copy link' }).className).not.toContain('btn-primary')

    // Owner sees Publish empty state with Change General access action, and Copy link stays sole btn-primary.
    fireEvent.click(screen.getByRole('tab', { name: 'Publish' }))
    expect(screen.getByText('This document is Invite only.')).toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Copy link' }).className).toContain('btn-primary')
    fireEvent.click(screen.getByRole('button', { name: 'Change General access' }))

    fireEvent.click(screen.getByRole('combobox', { name: 'General access' }))
    fireEvent.click(screen.getByRole('option', { name: 'Anyone with the link can view' }))

    expect(screen.getByText('Make public?')).toBeInTheDocument()
    const makePublicDialog = screen
      .getByText('Make public?')
      .closest('[role="alertdialog"]') as HTMLElement
    expect(makePublicDialog).toBeTruthy()
    fireEvent.click(within(makePublicDialog).getByRole('button', { name: 'Make public' }))

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/general-access',
        method: 'PUT',
        body: { generalAccess: 'view', slug: 'test-doc' }
      })
    )
  })

  it('hides tabs for non-owner on Invite only, keeps self row non-interactive, and confirms Leave document', async () => {
    seedUser(COLLAB_ID)
    seedDoc({
      generalAccess: 'invite',
      isPrivate: true,
      effectiveRole: 'edit',
      storedGrantRole: 'edit'
    })
    const requests: { url: string; method: string }[] = []
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      requests.push({ url, method })
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: makePeoplePayload({
              generalAccess: 'invite',
              effectiveRole: 'edit',
              grants: [
                {
                  userId: COLLAB_ID,
                  role: 'edit',
                  profile: { id: COLLAB_ID, display_name: 'Bob Collab' },
                  grantedBy: OWNER_ID,
                  createdAt: '2026-12-01T12:00:00.000Z',
                  effectiveRole: 'edit'
                }
              ]
            })
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({ success: true, data: { revoked: true } })
      } as Response
    }) as unknown as typeof fetch

    const { container, queryClient } = renderSharePopover()
    const sharedListKey = makeDocumentsKey({
      userId: COLLAB_ID,
      scope: 'shared',
      searchQuery: '',
      sortKey: 'updatedAt_desc'
    })
    queryClient.setQueryData(sharedListKey, {
      pages: [
        {
          total: 1,
          docs: [{ documentId: 'doc-share-1', slug: 'test-doc', title: 'Project Roadmap' }]
        }
      ],
      pageParams: [0]
    })

    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())
    expect(screen.queryByRole('tab', { name: 'Publish' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sharing settings' })).not.toBeInTheDocument()
    // Non-manager on Invite only has no InviteLinkSection, so Copy link stays the sole btn-primary.
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Copy link' }).className).toContain('btn-primary')
    expect(screen.getByText('(you)')).toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: /Access level for Bob Collab/i })
    ).not.toBeInTheDocument()
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'P' && element.textContent === 'Only Alice Owner can change this.'
      )
    ).toBeInTheDocument()

    const order: string[] = []
    jest.mocked(leaveOpenDocument).mockImplementationOnce(async ({ revokeGrant }) => {
      await revokeGrant()
      order.push('leave-teardown')
      return { wasOpen: true, lostOpenAccess: true }
    })
    mockRouterPush.mockImplementationOnce(() => {
      order.push('push')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Leave document' }))
    expect(screen.getByText('Leave document?')).toBeInTheDocument()
    const leaveDialog = screen
      .getByText('Leave document?')
      .closest('[role="alertdialog"]') as HTMLElement
    expect(leaveDialog).toBeTruthy()
    fireEvent.click(within(leaveDialog).getByRole('button', { name: 'Leave document' }))

    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith('/'))
    expect(requests).toContainEqual({
      url: 'http://rest.test/api/documents/doc-share-1/grants/me',
      method: 'DELETE'
    })
    expect(leaveOpenDocument).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-share-1', isInviteOnly: true })
    )
    expect(order).toEqual(['leave-teardown', 'push'])
    await waitFor(() =>
      expect(
        (queryClient.getQueryData(sharedListKey) as { pages: { docs: unknown[] }[] })?.pages[0].docs
      ).toEqual([])
    )
    expect(queryClient.getQueryState(sharedListKey)?.isInvalidated).toBe(true)
  })

  it('updates Connected AI apps policy in Sharing settings via PUT /settings', async () => {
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
            data: makePeoplePayload({ agentAccessPolicy: 'owner_only' })
          })
        } as Response
      }
      return { ok: true, json: async () => ({ success: true, data: body }) } as Response
    }) as unknown as typeof fetch

    renderSharePopover({ wrapInPopover: true })
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    expect(screen.getByRole('dialog', { name: 'Share “Project Roadmap”' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Sharing settings' }))
    expect(screen.getByRole('dialog', { name: 'Sharing settings' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Sharing settings' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Only my AI apps can edit/i })).toHaveAttribute(
      'aria-checked',
      'true'
    )

    fireEvent.click(screen.getByRole('radio', { name: /Block all AI apps/i }))

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: 'http://rest.test/api/documents/doc-share-1/settings',
        method: 'PUT',
        body: { agentAccessPolicy: 'disabled' }
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Back to Share' }))
    expect(screen.getByRole('heading', { name: 'Share “Project Roadmap”' })).toBeInTheDocument()
  })

  it('fails fast with error toast when offline and sends zero mutation requests', async () => {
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

    renderSharePopover()
    await waitFor(() => expect(screen.getByText('People with access · 2')).toBeInTheDocument())

    act(() => {
      onlineManager.setOnline(false)
    })

    // Try changing General access while offline.
    fireEvent.click(screen.getByRole('combobox', { name: 'General access' }))
    fireEvent.click(screen.getByRole('option', { name: 'Anyone with the link can view' }))
    expect(toast.Error).toHaveBeenCalledWith('You are offline. This change was not saved.')

    // Try changing collaborator role while offline.
    fireEvent.click(screen.getByRole('combobox', { name: 'Access level for Bob Collab' }))
    fireEvent.click(screen.getByRole('option', { name: 'Can edit' }))
    expect(toast.Error).toHaveBeenCalledTimes(2)
    expect(mutationSpy).not.toHaveBeenCalled()
  })

  it('shows Open document notice with single btn-primary and calls duplicate or sign-in', async () => {
    seedDoc({ ownerId: null, ownerProfile: null, generalAccess: 'edit' })
    const duplicateCalls: string[] = []
    global.fetch = jest.fn(async (input) => {
      const url = String(input)
      if (url.endsWith('/duplicate')) {
        duplicateCalls.push(url)
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { documentId: 'doc-copy', slug: 'copy-doc', title: 'Project Roadmap (copy)' }
          })
        } as Response
      }
      return {
        ok: true,
        json: async () => ({ success: true, data: makePeoplePayload() })
      } as Response
    }) as unknown as typeof fetch

    const { container, unmount } = renderSharePopover()
    expect(screen.getByText('Open document (no owner)')).toBeInTheDocument()
    // Open doc keeps Publish visible, hides Sharing settings gear, and enforces max one btn-primary.
    expect(screen.getByRole('tab', { name: 'Publish' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sharing settings' })).not.toBeInTheDocument()
    expect(container.querySelectorAll('.btn-primary')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Make a copy to own' }))
    await waitFor(() =>
      expect(duplicateCalls).toEqual(['http://rest.test/api/documents/doc-share-1/duplicate'])
    )

    // Signed-out user clicking Make a copy to own is prompted to sign in.
    unmount()
    seedUser(null)
    renderSharePopover()
    fireEvent.click(screen.getByRole('button', { name: 'Make a copy to own' }))
    expect(openInlineSignInDialog).toHaveBeenCalledTimes(1)
  })
})
