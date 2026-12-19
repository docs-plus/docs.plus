import '@testing-library/jest-dom'

import { isEmbeddedWebView } from '@components/auth/authLanding'
import { useAuthStore } from '@stores'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { INVITE_TOKEN_STORAGE_KEY } from '@utils/inviteTokenStorage'
import type { ReactNode } from 'react'

import InvitePage from '../../../pages/invite'

const routerReplace = jest.fn<Promise<boolean>, [string]>()
const signInWithOAuth = jest.fn()
const signOut = jest.fn()
const getSession = jest.fn<Promise<{ data: { session: { access_token: string } | null } }>, []>()
const signInWithOtp = jest.fn()
const copyToClipboard = jest.fn<Promise<boolean>, [string]>()
const clearMediaSession = jest.fn<Promise<void>, [AbortSignal | undefined]>()

jest.mock('next/router', () => ({
  useRouter: () => ({
    isReady: true,
    pathname: '/invite',
    asPath: '/invite',
    query: {},
    replace: (url: string) => routerReplace(url),
    push: jest.fn()
  })
}))

jest.mock('next/head', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <>{children}</>
}))

jest.mock('@api', () => ({
  signInWithOAuth: (...args: unknown[]) => signInWithOAuth(...args),
  signOut: (...args: unknown[]) => signOut(...args)
}))

jest.mock('@components/ui/Avatar', () => ({
  Avatar: () => null
}))

jest.mock('@components/toast', () => ({
  Error: jest.fn(),
  Info: jest.fn(),
  Success: jest.fn()
}))

jest.mock('@hooks/mediaSession', () => ({
  clearMediaSession: (signal?: AbortSignal) => clearMediaSession(signal)
}))

jest.mock('@utils/observability', () => ({
  captureUnknown: jest.fn()
}))

jest.mock('@utils/clipboard', () => ({
  copyToClipboard: (text: string) => copyToClipboard(text)
}))

jest.mock('@utils/supabase', () => ({
  supabaseClient: {
    auth: {
      getSession: () => getSession(),
      signInWithOtp: (...args: unknown[]) => signInWithOtp(...args)
    }
  }
}))

const LINK_TOKEN = 'dpi_550e8400-e29b-41d4-a716-446655440010.sig_LinkToken123'
const EMAIL_TOKEN = 'dpe_550e8400-e29b-41d4-a716-446655440011.sig_EmailToken456'
const API_BASE = 'https://api.docs.plus/api'

const originalUserAgent = navigator.userAgent

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: ua
  })
}

function setAuthState(options: {
  loading?: boolean
  user?: { id: string; email: string; is_anonymous?: boolean } | null
}) {
  useAuthStore.setState({
    loading: options.loading ?? false,
    session: (options.user ?? null) as never,
    profile: options.user
      ? ({
          id: options.user.id,
          username: options.user.email.split('@')[0],
          display_name: 'Bob Example',
          avatar_url: null
        } as never)
      : null,
    profileError: false
  })
}

describe('isEmbeddedWebView (invite coverage)', () => {
  it('detects common social, messaging, and mail embedded webviews', () => {
    expect(isEmbeddedWebView('Mozilla/5.0 WhatsApp/2.24.1')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Instagram 310.0')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 [FBAN/FBIOS;FBAV/440.0]')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 [FB_IAB/FB4A;FBAV/440.0]')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Line/14.1.0')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 Gmail/6.0')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 GSA/300.0 Mobile/15E148')).toBe(true)
    expect(isEmbeddedWebView('Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) Chrome/120.0')).toBe(
      true
    )
  })

  it('does not flag standard desktop or mobile browsers', () => {
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36'
      )
    ).toBe(false)
    expect(
      isEmbeddedWebView(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1'
      )
    ).toBe(false)
  })
})

describe('InvitePage', () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_RESTAPI_URL
  const originalFetch = global.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    process.env.NEXT_PUBLIC_RESTAPI_URL = API_BASE
    window.sessionStorage.clear()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/invite')
    setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36'
    )
    setAuthState({ loading: false, user: null })
    routerReplace.mockResolvedValue(true)
    signInWithOAuth.mockResolvedValue({ data: {}, error: null })
    signOut.mockResolvedValue({ data: null, error: null })
    signInWithOtp.mockResolvedValue({ data: {}, error: null })
    getSession.mockResolvedValue({ data: { session: null } })
    copyToClipboard.mockResolvedValue(true)
    clearMediaSession.mockResolvedValue(undefined)
  })

  afterEach(() => {
    process.env.NEXT_PUBLIC_RESTAPI_URL = originalApiUrl
    global.fetch = originalFetch
    setUserAgent(originalUserAgent)
  })

  it('strips the invite fragment via history.replaceState on mount and stashes only in sessionStorage', async () => {
    window.history.replaceState(null, '', `/invite#${LINK_TOKEN}`)
    const replaceSpy = jest.spyOn(window.history, 'replaceState')

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          kind: 'link',
          documentId: 'doc-1',
          slug: 'roadmap-q4',
          title: 'Q4 Roadmap',
          role: 'edit',
          inviterName: 'Alice',
          expiresAt: '2026-12-14T00:00:00.000Z'
        }
      })
    })) as unknown as typeof fetch

    render(<InvitePage />)

    expect(
      await screen.findByRole('heading', { name: 'Alice invited you to Q4 Roadmap' })
    ).toBeInTheDocument()
    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/invite')
    expect(window.location.hash).toBe('')
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toContain(LINK_TOKEN)
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(screen.getByText('Role: Can edit')).toBeInTheDocument()

    replaceSpy.mockRestore()
  })

  it('shows the in-app browser warning for embedded webviews and copies the full invite link', async () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) WhatsApp/2.24.1')
    window.history.replaceState(null, '', `/invite#${LINK_TOKEN}`)

    render(<InvitePage />)

    expect(
      await screen.findByRole('heading', { name: 'Open this link in your browser' })
    ).toBeInTheDocument()
    expect(window.location.hash).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }))
    await waitFor(() =>
      expect(copyToClipboard).toHaveBeenCalledWith(`${window.location.origin}/invite#${LINK_TOKEN}`)
    )
    expect(screen.getByRole('link', { name: 'Go to homepage' })).toHaveAttribute('href', '/')
    expect(screen.getByRole('link', { name: 'Go to my documents' })).toHaveAttribute(
      'href',
      '/#settings?tab=documents'
    )
  })

  it('renders the invalid card on 404 preview responses and clears stored tokens', async () => {
    window.history.replaceState(null, '', `/invite#${LINK_TOKEN}`)
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ success: false, error: { code: 'NOT_FOUND' } })
    })) as unknown as typeof fetch

    render(<InvitePage />)

    expect(
      await screen.findByRole('heading', { name: 'This invite link is no longer valid.' })
    ).toBeInTheDocument()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(screen.getByRole('link', { name: 'Go to homepage' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to my documents' })).toBeInTheDocument()
  })

  it('renders signed-out preview and mirrors to localStorage only when sending an email magic link', async () => {
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/email/validate')) {
        return { ok: true, status: 200, json: async () => ({ isValid: true }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            kind: 'email',
            documentId: 'doc-2',
            slug: 'design-brief',
            title: 'Design Brief',
            role: 'comment',
            inviterName: 'Maya',
            email: 'alice@example.com',
            note: 'Please leave feedback on section 2.',
            expiresAt: '2026-12-20T00:00:00.000Z'
          }
        })
      }
    }) as unknown as typeof fetch

    render(<InvitePage />)

    expect(
      await screen.findByRole('heading', { name: 'Maya invited you to Design Brief' })
    ).toBeInTheDocument()
    expect(screen.getByText('Role: Can comment')).toBeInTheDocument()
    expect(screen.getByText('Please leave feedback on section 2.')).toBeInTheDocument()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Send magic link' }))

    await waitFor(() =>
      expect(signInWithOtp).toHaveBeenCalledWith({
        email: 'alice@example.com',
        options: { emailRedirectTo: `${window.location.origin}/invite` }
      })
    )
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toContain(EMAIL_TOKEN)
  })

  it('redeems a signed-in invite, clears storage, and navigates to the document slug', async () => {
    setAuthState({ loading: false, user: { id: 'user-1', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-1' } } })
    window.history.replaceState(null, '', `/invite#${LINK_TOKEN}`)

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'link',
              documentId: 'doc-1',
              slug: 'roadmap-q4',
              title: 'Q4 Roadmap',
              role: 'edit',
              inviterName: 'Alice',
              note: 'Welcome aboard!',
              expiresAt: '2026-12-14T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'granted',
            documentId: 'doc-1',
            slug: 'roadmap-q4',
            role: 'edit'
          }
        })
      }
    })
    global.fetch = fetchMock as unknown as typeof fetch

    render(<InvitePage />)

    expect(await screen.findByText("You're invited as Can edit")).toBeInTheDocument()
    expect(screen.getByText('Welcome aboard!')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Join document' }))

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/roadmap-q4'))
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE}/documents/invites/redeem`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer bearer-jwt-1' }),
        body: JSON.stringify({ token: LINK_TOKEN })
      })
    )
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })

  it('renders the unavailable document card on 410 redeem responses and clears stashed tokens', async () => {
    setAuthState({ loading: false, user: { id: 'user-1', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-1' } } })
    window.history.replaceState(null, '', `/invite#${LINK_TOKEN}`)

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'link',
              documentId: 'doc-1',
              slug: 'trashed-doc',
              title: 'Old Plan',
              role: 'view',
              inviterName: 'Alice',
              expiresAt: '2026-12-14T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: false,
        status: 410,
        json: async () => ({
          success: false,
          error: { code: 'DOCUMENT_UNAVAILABLE', message: 'This document is no longer available' }
        })
      }
    }) as unknown as typeof fetch

    render(<InvitePage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Join document' }))

    expect(
      await screen.findByRole('heading', { name: 'This document is no longer available.' })
    ).toBeInTheDocument()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })

  it('shows Switch account and Continue as on non-full email mismatch and redeems with confirmMismatch', async () => {
    setAuthState({ loading: false, user: { id: 'user-2', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-2' } } })
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'email',
              documentId: 'doc-3',
              slug: 'team-spec',
              title: 'Team Spec',
              role: 'edit',
              inviterName: 'Alice',
              email: 'alice@example.com',
              emailMismatch: true,
              allowMismatchClaim: true,
              expiresAt: '2026-12-20T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'granted',
            documentId: 'doc-3',
            slug: 'team-spec',
            role: 'edit'
          }
        })
      }
    })
    global.fetch = fetchMock as unknown as typeof fetch

    render(<InvitePage />)

    const switchButton = await screen.findByRole('button', { name: 'Switch account' })
    const continueButton = screen.getByRole('button', { name: 'Continue as bob@example.com' })
    expect(switchButton.className).toContain('btn-primary')
    expect(continueButton.className).not.toContain('btn-primary')
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === 'P' &&
          node.textContent ===
            "This invite was sent to alice@example.com, but you're signed in as bob@example.com."
      )
    ).toBeInTheDocument()

    fireEvent.click(continueButton)

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/team-spec'))
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE}/documents/invites/redeem`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ token: EMAIL_TOKEN, confirmMismatch: true })
      })
    )
  })

  it('hides Continue as and requires Switch account for Full access email mismatch', async () => {
    setAuthState({ loading: false, user: { id: 'user-2', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-2' } } })
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          kind: 'email',
          documentId: 'doc-4',
          slug: 'finance-plan',
          title: 'Finance Plan',
          role: 'full',
          inviterName: 'Alice',
          email: 'alice@example.com',
          emailMismatch: true,
          allowMismatchClaim: false,
          expiresAt: '2026-12-20T00:00:00.000Z'
        }
      })
    })) as unknown as typeof fetch

    render(<InvitePage />)

    const switchButton = await screen.findByRole('button', { name: 'Switch account' })
    expect(switchButton.className).toContain('btn-primary')
    expect(screen.queryByRole('button', { name: /Continue as/i })).not.toBeInTheDocument()
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === 'P' &&
          node.textContent ===
            "This Full access invite was sent to alice@example.com, but you're signed in as bob@example.com. Sign in as alice@example.com to accept."
      )
    ).toBeInTheDocument()

    // Clicking Switch account keeps the token stashed, signs out, and shows sign-in controls.
    fireEvent.click(switchButton)

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toContain(EMAIL_TOKEN)
  })

  it('recovers busy latches on redeem or switch throws and uses profile full_name via resolveDisplayName', async () => {
    useAuthStore.setState({
      loading: false,
      session: { id: 'user-3', email: 'carol@example.com' } as never,
      profile: {
        id: 'user-3',
        username: 'carol',
        display_name: null,
        full_name: 'Carol Danvers',
        avatar_url: null
      } as never,
      profileError: false
    })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-3' } } })
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'email',
              documentId: 'doc-5',
              slug: 'ops-plan',
              title: 'Ops Plan',
              role: 'edit',
              inviterName: 'Alice',
              email: 'carol@example.com',
              expiresAt: '2026-12-20T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { status: 'granted', documentId: 'doc-5', slug: 'ops-plan', role: 'edit' }
        })
      }
    }) as unknown as typeof fetch

    routerReplace.mockRejectedValueOnce(new Error('navigation aborted'))

    render(<InvitePage />)

    expect(await screen.findByText('Carol Danvers')).toBeInTheDocument()
    const joinBtn = screen.getByRole('button', { name: 'Join document' })
    fireEvent.click(joinBtn)

    await waitFor(() =>
      expect(
        screen.getByText('Could not accept this invitation right now. Try again shortly.')
      ).toBeInTheDocument()
    )
    expect(joinBtn).toBeEnabled()
  })

  it('recovers switchBusy latch when signOut throws during Switch account', async () => {
    setAuthState({ loading: false, user: { id: 'user-2', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-2' } } })
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          kind: 'email',
          documentId: 'doc-4',
          slug: 'finance-plan',
          title: 'Finance Plan',
          role: 'full',
          inviterName: 'Alice',
          email: 'alice@example.com',
          emailMismatch: true,
          allowMismatchClaim: false,
          expiresAt: '2026-12-20T00:00:00.000Z'
        }
      })
    })) as unknown as typeof fetch

    signOut.mockRejectedValueOnce(new Error('network reset'))

    render(<InvitePage />)

    const switchBtn = await screen.findByRole('button', { name: 'Switch account' })
    fireEvent.click(switchBtn)

    await waitFor(() =>
      expect(screen.getByText("Couldn't sign out. Try again.")).toBeInTheDocument()
    )
    expect(switchBtn).toBeEnabled()
  })

  it('passes prompt=select_account immediately after Switch account signOut even before clearMediaSession settles', async () => {
    setAuthState({ loading: false, user: { id: 'user-2', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-jwt-2' } } })
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          kind: 'email',
          documentId: 'doc-4',
          slug: 'finance-plan',
          title: 'Finance Plan',
          role: 'full',
          inviterName: 'Alice',
          email: 'alice@example.com',
          emailMismatch: true,
          allowMismatchClaim: false,
          expiresAt: '2026-12-20T00:00:00.000Z'
        }
      })
    })) as unknown as typeof fetch

    let finishMediaClear!: () => void
    clearMediaSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishMediaClear = resolve
        })
    )
    // Simulate Supabase onAuthStateChange('SIGNED_OUT') clearing authStore during signOut()
    // before clearMediaSession() resolves.
    signOut.mockImplementationOnce(async () => {
      useAuthStore.getState().setSession(null)
      useAuthStore.getState().setProfile(null)
      return { error: null }
    })
    signInWithOAuth.mockResolvedValue({ error: null })

    render(<InvitePage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Switch account' }))

    const googleBtn = await screen.findByRole('button', { name: 'Continue with Google' })
    fireEvent.click(googleBtn)

    await waitFor(() =>
      expect(signInWithOAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'google',
          options: expect.objectContaining({
            queryParams: expect.objectContaining({
              prompt: 'select_account',
              login_hint: 'alice@example.com'
            })
          })
        })
      )
    )

    await act(async () => {
      finishMediaClear()
    })
  })

  it('restores focus to the email input when clicking Use a different email after sending a magic link', async () => {
    window.history.replaceState(null, '', `/invite#${EMAIL_TOKEN}`)
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/email/validate')) {
        return { ok: true, status: 200, json: async () => ({ isValid: true }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            kind: 'email',
            documentId: 'doc-6',
            slug: 'launch-doc',
            title: 'Launch Doc',
            role: 'edit',
            inviterName: 'Alice',
            email: 'dana@example.com',
            expiresAt: '2026-12-20T00:00:00.000Z'
          }
        })
      }
    }) as unknown as typeof fetch

    render(<InvitePage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Send magic link' }))
    const backBtn = await screen.findByRole('button', { name: 'Use a different email' })
    fireEvent.click(backBtn)

    const emailInput = await screen.findByLabelText('Email')
    expect(emailInput).toHaveFocus()
  })

  it('handles #dpt_ ownership transfer: exact-email mismatch blocks Continue as, Accept redirects, and Decline shows declined state', async () => {
    const TRANSFER_TOKEN = 'dpt_550e8400-e29b-41d4-a716-446655440099.sig_TRANSFER'

    // 1. Mismatch account must NEVER get Continue as
    setAuthState({ loading: false, user: { id: 'user-wrong', email: 'wrong@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-wrong' } } })
    window.history.replaceState(null, '', `/invite#${TRANSFER_TOKEN}`)

    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          kind: 'transfer',
          documentId: 'doc-own-1',
          slug: 'company-handbook',
          title: 'Company Handbook',
          role: 'owner',
          inviterName: 'Alice',
          email: 'bob@example.com',
          emailMismatch: true,
          allowMismatchClaim: false,
          expiresAt: '2026-12-27T00:00:00.000Z'
        }
      })
    })) as unknown as typeof fetch

    const first = render(<InvitePage />)
    expect(window.location.hash).toBe('')
    expect(
      await screen.findByRole('heading', { name: 'Sign in with the recipient email' })
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Switch account' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Continue as/i })).not.toBeInTheDocument()
    first.unmount()

    // 2. Matching recipient accepts ownership
    setAuthState({ loading: false, user: { id: 'user-bob', email: 'bob@example.com' } })
    getSession.mockResolvedValue({ data: { session: { access_token: 'bearer-bob' } } })
    window.history.replaceState(null, '', `/invite#${TRANSFER_TOKEN}`)

    const acceptFetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'transfer',
              documentId: 'doc-own-1',
              slug: 'company-handbook',
              title: 'Company Handbook',
              role: 'owner',
              inviterName: 'Alice',
              email: 'bob@example.com',
              emailMismatch: false,
              allowMismatchClaim: false,
              expiresAt: '2026-12-27T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'granted',
            documentId: 'doc-own-1',
            slug: 'company-handbook',
            role: 'owner'
          }
        })
      }
    })
    global.fetch = acceptFetch as unknown as typeof fetch

    const second = render(<InvitePage />)
    expect(
      await screen.findByRole('heading', {
        name: 'Alice wants to transfer ownership of Company Handbook to you'
      })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Accept ownership' }))
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/company-handbook'))
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
    second.unmount()

    // 3. Matching recipient declines ownership
    window.history.replaceState(null, '', `/invite#${TRANSFER_TOKEN}`)
    const declineFetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/documents/invites/preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              kind: 'transfer',
              documentId: 'doc-own-1',
              slug: 'company-handbook',
              title: 'Company Handbook',
              role: 'owner',
              inviterName: 'Alice',
              email: 'bob@example.com',
              emailMismatch: false,
              allowMismatchClaim: false,
              expiresAt: '2026-12-27T00:00:00.000Z'
            }
          })
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { status: 'declined', documentId: 'doc-own-1' } })
      }
    })
    global.fetch = declineFetch as unknown as typeof fetch

    render(<InvitePage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }))
    expect(
      await screen.findByRole('heading', { name: 'Ownership transfer declined.' })
    ).toBeInTheDocument()
    expect(declineFetch).toHaveBeenCalledWith(
      `${API_BASE}/documents/invites/decline`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer bearer-bob' }),
        body: JSON.stringify({ token: TRANSFER_TOKEN })
      })
    )
    expect(window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY)).toBeNull()
  })
})
