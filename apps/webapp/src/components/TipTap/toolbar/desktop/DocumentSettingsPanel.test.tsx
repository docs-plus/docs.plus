import { useAuthStore, useStore } from '@stores'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

import DocumentSettingsPanel from './DocumentSettingsPanel'

jest.mock('@utils/openInlineSignInDialog', () => ({
  openInlineSignInDialog: jest.fn()
}))

jest.mock('@hooks/useDismissPanel', () => ({
  useDismissPanel: () => jest.fn()
}))

jest.mock('@services/documentFollow', () => ({
  useDocumentFollow: () => ({
    following: false,
    canToggle: true,
    toggle: jest.fn(),
    readPending: false
  })
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok-1' } } })
    }
  }
}))

jest.mock('@components/toast', () => ({
  Warning: jest.fn(),
  Success: jest.fn(),
  Error: jest.fn(),
  Loading: jest.fn()
}))

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const MEMBER_ID = '22222222-2222-4222-8222-222222222222'

const seedWorkspace = (overrides: Record<string, unknown> = {}) => {
  useStore.setState((state) => ({
    settings: {
      ...state.settings,
      isAuthServiceAvailable: true,
      workspaceJoin: 'joined',
      metadata: {
        documentId: 'doc-1',
        slug: 'my-pad',
        title: 'My Pad',
        description: 'Initial summary',
        keywords: ['notes'],
        isPrivate: false,
        readOnly: false,
        ownerId: OWNER_ID,
        ownerProfile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
        createdAt: '2026-10-15T10:00:00.000Z',
        docClientId: 'public.doc-1',
        ...overrides
      } as typeof state.settings.metadata
    }
  }))
}

const renderPanel = (variant: 'popover' | 'sheet' = 'popover') => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <DocumentSettingsPanel variant={variant} />
      </QueryClientProvider>
    )
  }
}

describe('DocumentSettingsPanel About autosave and People', () => {
  const realFetch = global.fetch
  const realRestApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
  const initialAuth = useAuthStore.getState()
  const initialWorkspace = useStore.getState().settings

  beforeEach(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = 'http://rest.test/api'
    onlineManager.setOnline(true)
    jest.clearAllMocks()
    useAuthStore.setState({
      loading: false,
      profileError: false,
      profile: { id: OWNER_ID } as typeof initialAuth.profile,
      session: { id: OWNER_ID } as typeof initialAuth.session
    })
    seedWorkspace()
  })

  afterEach(() => {
    cleanup()
    act(() => {
      onlineManager.setOnline(true)
    })
    global.fetch = realFetch
    process.env.NEXT_PUBLIC_RESTAPI_URL = realRestApiUrl
    useAuthStore.setState(initialAuth)
    useStore.setState({ settings: initialWorkspace })
  })

  it('omits Save details on popover and sheet, saves changed fields, and writes back metadata', async () => {
    const putBodies: Record<string, unknown>[] = []
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { lastEdit: null, editors: [], visitorCount: 0, visitors: [] }
          })
        } as Response
      }
      const parsed = JSON.parse(String(init?.body ?? '{}'))
      putBodies.push(parsed)
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: {
            documentId: 'doc-1',
            readOnly: false,
            isPrivate: false,
            description: parsed.description ?? 'Initial summary',
            keywords: parsed.keywords ?? ['notes']
          }
        })
      } as Response
    }) as unknown as typeof fetch

    const sheet = renderPanel('sheet')
    expect(screen.queryByRole('button', { name: 'Save details' })).not.toBeInTheDocument()
    sheet.unmount()

    const { unmount } = renderPanel('popover')
    expect(screen.queryByRole('button', { name: 'Save details' })).not.toBeInTheDocument()
    expect(screen.getByText('Owner')).toBeInTheDocument()
    expect(screen.getByText('Created')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const textarea = screen.getByLabelText('Description')
    fireEvent.change(textarea, { target: { value: 'Updated summary' } })
    fireEvent.blur(textarea)

    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
    expect(putBodies[0]).toEqual({ description: 'Updated summary', slug: 'my-pad' })
    expect(useStore.getState().settings.metadata.description).toBe('Updated summary')

    const keywordInput = screen.getByLabelText('Keywords')
    fireEvent.change(keywordInput, { target: { value: 'design' } })
    fireEvent.keyDown(keywordInput, { key: 'Enter' })

    await waitFor(() =>
      expect(useStore.getState().settings.metadata.keywords).toEqual(['notes', 'design'])
    )
    expect(putBodies[1]).toEqual({ keywords: ['notes', 'design'], slug: 'my-pad' })

    // Unmount flushes an unblurred description change.
    fireEvent.change(textarea, { target: { value: 'Flushed on close' } })
    unmount()

    await waitFor(() =>
      expect(useStore.getState().settings.metadata.description).toBe('Flushed on close')
    )
    expect(putBodies[2]).toEqual({ description: 'Flushed on close', slug: 'my-pad' })
  })

  it('shows offline paused copy and error retry for About autosave', async () => {
    let failPut = true
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/people')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: { lastEdit: null, editors: [], visitorCount: 0, visitors: [] }
          })
        } as Response
      }
      if (failPut) return { ok: false, status: 500 } as Response
      const parsed = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          success: true,
          data: { documentId: 'doc-1', readOnly: false, isPrivate: false, ...parsed }
        })
      } as Response
    }) as unknown as typeof fetch

    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    // Offline pauses the mutation and displays offline copy instead of Saving…
    act(() => {
      onlineManager.setOnline(false)
    })
    const textarea = screen.getByLabelText('Description')
    fireEvent.change(textarea, { target: { value: 'Offline text' } })
    fireEvent.blur(textarea)

    await waitFor(() =>
      expect(screen.getByText('Saves when you are back online.')).toBeInTheDocument()
    )
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()

    // Reconnecting runs the paused PUT, hits 500, and exposes Try again.
    act(() => {
      onlineManager.setOnline(true)
    })
    await waitFor(() => expect(screen.getByText('Couldn’t save.')).toBeInTheDocument())

    failPut = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())
  })

  it('shows sign-in prompt in People without fetching when signed out', () => {
    useAuthStore.setState({ loading: false, profile: null, session: null })
    const fetchSpy = jest.fn()
    global.fetch = fetchSpy as unknown as typeof fetch

    renderPanel()
    expect(screen.getByText('Sign in to see who works on this document.')).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(openInlineSignInDialog).toHaveBeenCalledTimes(1)
  })

  it('renders Editors, owner-only Visitors, and 5-row expansion cap in People', async () => {
    const recentIso = new Date(Date.now() - 5 * 60_000).toISOString()
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          lastEdit: {
            userId: OWNER_ID,
            profile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
            lastEditAt: recentIso
          },
          editors: [
            {
              userId: OWNER_ID,
              profile: { id: OWNER_ID, display_name: 'Alice Owner', full_name: 'Alice Owner' },
              lastEditAt: recentIso,
              isOwner: true
            },
            {
              userId: MEMBER_ID,
              profile: { id: MEMBER_ID, display_name: 'Bob Editor', full_name: 'Bob Editor' },
              lastEditAt: recentIso,
              isOwner: false
            }
          ],
          visitorCount: 4,
          visitors: [
            {
              userId: 'v-1',
              profile: { id: 'v-1', display_name: 'Visitor One' },
              lastSeenAt: recentIso
            },
            {
              userId: 'v-2',
              profile: { id: 'v-2', display_name: 'Visitor Two' },
              lastSeenAt: recentIso
            },
            {
              userId: 'v-3',
              profile: { id: 'v-3', display_name: 'Visitor Three' },
              lastSeenAt: recentIso
            },
            {
              userId: 'v-4',
              profile: { id: 'v-4', display_name: 'Visitor Four' },
              lastSeenAt: recentIso
            }
          ]
        }
      })
    })) as unknown as typeof fetch

    renderPanel()

    await waitFor(() => expect(screen.getByText('People · 6')).toBeInTheDocument())
    expect(screen.getByText('Editors · 2')).toBeInTheDocument()
    expect(screen.getByText('Visitors · 4')).toBeInTheDocument()
    expect(screen.getByText('(you)')).toBeInTheDocument()
    expect(screen.getByText('Visitor Three')).toBeInTheDocument()
    expect(screen.queryByText('Visitor Four')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show all 6 people' }))
    expect(screen.getByText('Visitor Four')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Editors wrote in it. Visitors only opened it. Edits made while signed out have no name.'
      )
    ).toBeInTheDocument()
  })

  it('hides Visitor rows and About Edit button for non-owners', async () => {
    useAuthStore.setState({
      loading: false,
      profileError: false,
      profile: { id: MEMBER_ID } as typeof initialAuth.profile,
      session: { id: MEMBER_ID } as typeof initialAuth.session
    })

    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          lastEdit: null,
          editors: [
            {
              userId: OWNER_ID,
              profile: { id: OWNER_ID, display_name: 'Alice Owner' },
              lastEditAt: null,
              isOwner: true
            }
          ],
          visitorCount: 3
        }
      })
    })) as unknown as typeof fetch

    renderPanel()

    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('People · 4')).toBeInTheDocument())
    expect(screen.getByText('Visitors · 3')).toBeInTheDocument()
    expect(screen.getByText('Only the owner sees who visited.')).toBeInTheDocument()
  })

  it('shows People error state with Try again when the fetch fails', async () => {
    let shouldFail = true
    global.fetch = jest.fn(async () =>
      shouldFail
        ? ({ ok: false, status: 503 } as Response)
        : ({
            ok: true,
            json: async () => ({
              success: true,
              data: { lastEdit: null, editors: [], visitorCount: 0, visitors: [] }
            })
          } as Response)
    ) as unknown as typeof fetch

    renderPanel()

    await waitFor(() => expect(screen.getByText('Couldn’t load people.')).toBeInTheDocument())
    shouldFail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('People · 0')).toBeInTheDocument())
  })
})
