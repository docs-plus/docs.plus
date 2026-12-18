import { isAuthRetryableFetchError, type Session, type User } from '@supabase/supabase-js'

import { API_URL } from '@/constants/config'
import { logError } from '@/utils/logger'

export const PUBLIC_PAGES = new Set(['/login', '/unauthorized', '/_error', '/404'])

const TOKEN_EXPIRY_BUFFER_SEC = 30
const DEFAULT_TOKEN_TTL_SEC = 300

export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export function isRetryableAdminError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 502 || error.status === 503 || error.status === 504
  }
  return true
}

/** auth-js returns (not throws) AuthError for 429/5xx/network — keep session intact and allow retry. */
export function isTransientAuthError(error: { status?: number } | null | undefined): boolean {
  if (error == null) return false
  const status = error.status
  return isAuthRetryableFetchError(error) || status == null || status === 429 || status >= 500
}

export interface AuthErrorLike {
  status?: number
  message?: string
}

export interface AdminSessionPorts {
  auth: {
    getSession: () => Promise<{ data: { session: Session | null }; error: AuthErrorLike | null }>
    getUser: () => Promise<{ data: { user: User | null }; error: AuthErrorLike | null }>
    refreshSession: () => Promise<{
      data: { session: Session | null }
      error: AuthErrorLike | null
    }>
    signOut: () => Promise<unknown>
    checkIsAdmin: (userId: string) => Promise<{ data: boolean | null; error: unknown }>
  }
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  apiUrl: string
  nowSec?: () => number
}

export type AdminVerifyOutcome =
  | { kind: 'ok'; user: User; accessToken: string | null }
  | { kind: 'unauthenticated' }
  | { kind: 'unauthorized' }
  | { kind: 'transient'; message: string; cause?: unknown }

export type AuthFailureListener = (status: 401 | 403) => void

export interface AdminSession {
  syncSession: (session: Session | null) => void
  verifyAdmin: (
    session: Session | null,
    options?: { checkRevocation?: boolean }
  ) => Promise<AdminVerifyOutcome>
  resetVerification: () => void
  getValidAccessToken: () => Promise<string>
  refreshAccessToken: (failedToken?: string) => Promise<string | null>
  request: <T>(endpoint: string, options?: RequestInit) => Promise<T>
  signOut: () => Promise<void>
  onAuthFailure: (fn: AuthFailureListener) => () => void
}

function extractErrorDetails(body: unknown): { message: string | null; code?: string } {
  if (typeof body !== 'object' || body === null) return { message: null }
  const record = body as Record<string, unknown>

  let message: string | null = null
  const err = record.error
  if (typeof err === 'string') {
    message = err
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof (err as { message?: unknown }).message === 'string'
  ) {
    message = (err as { message: string }).message
  }

  let code: string | undefined
  if (typeof record.code === 'string') {
    code = record.code
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
  ) {
    code = (err as { code: string }).code
  }

  return { message, code }
}

function isAuthGateForbidden(code: string | undefined, message: string | null): boolean {
  return (
    code === 'ADMIN_ACCESS_REQUIRED' ||
    code === 'CONNECTED_APP_FORBIDDEN' ||
    message === 'Admin access required'
  )
}

export function createAdminSession(ports: AdminSessionPorts): AdminSession {
  const nowSec = ports.nowSec ?? (() => Math.floor(Date.now() / 1000))
  const apiUrl = ports.apiUrl.replace(/\/+$/, '')

  let cachedAccessToken: string | null = null
  let cachedTokenExpiresAt = 0
  let verifiedUserId: string | null = null
  let epoch = 0
  let verifySeq = 0
  let authFailureEmitted = false
  let tokenPromise: Promise<string> | null = null
  let refreshPromise: Promise<string | null> | null = null
  let verifyInFlight: { userId: string; promise: Promise<AdminVerifyOutcome> } | null = null
  const authFailureListeners = new Set<AuthFailureListener>()

  function syncTokenCache(session: Session | null): void {
    if (session?.access_token) {
      cachedAccessToken = session.access_token
      cachedTokenExpiresAt = session.expires_at ?? nowSec() + DEFAULT_TOKEN_TTL_SEC
      authFailureEmitted = false
    } else {
      cachedAccessToken = null
      cachedTokenExpiresAt = 0
    }
  }

  function syncSession(session: Session | null): void {
    syncTokenCache(session)
    const nextUserId = session?.user?.id ?? null
    if (nextUserId !== verifiedUserId) {
      verifiedUserId = null
    }
    if (verifyInFlight && verifyInFlight.userId !== nextUserId) {
      verifySeq += 1
      verifyInFlight = null
    }
  }

  function resetVerification(): void {
    verifiedUserId = null
    verifySeq += 1
    verifyInFlight = null
  }

  function emitAuthFailure(status: 401 | 403, requestEpoch: number): void {
    if (epoch !== requestEpoch || authFailureEmitted) return
    authFailureEmitted = true
    epoch += 1
    cachedAccessToken = null
    cachedTokenExpiresAt = 0
    verifiedUserId = null
    for (const listener of authFailureListeners) {
      listener(status)
    }
  }

  async function verifyAdmin(
    session: Session | null,
    options?: { checkRevocation?: boolean }
  ): Promise<AdminVerifyOutcome> {
    syncSession(session)
    const authUser = session?.user ?? null

    if (!authUser) {
      return { kind: 'unauthenticated' }
    }

    if (verifiedUserId === authUser.id) {
      return {
        kind: 'ok',
        user: authUser,
        accessToken: session?.access_token ?? null
      }
    }

    if (verifyInFlight && verifyInFlight.userId === authUser.id) {
      return verifyInFlight.promise
    }

    const startEpoch = epoch
    const seq = ++verifySeq
    const checkRevocation = options?.checkRevocation ?? false

    const pending: Promise<AdminVerifyOutcome> = (async (): Promise<AdminVerifyOutcome> => {
      try {
        const [userResult, adminResult] = await Promise.all([
          checkRevocation
            ? ports.auth.getUser()
            : Promise.resolve({ data: { user: authUser }, error: null }),
          ports.auth.checkIsAdmin(authUser.id)
        ])

        if (epoch !== startEpoch || verifySeq !== seq) {
          return { kind: 'unauthenticated' }
        }

        if (userResult.error) {
          if (isTransientAuthError(userResult.error)) {
            logError('Transient auth verification failure:', userResult.error)
            return {
              kind: 'transient',
              message: 'Could not verify your session right now. Check your connection and retry.',
              cause: userResult.error
            }
          }
          syncTokenCache(null)
          verifiedUserId = null
          return { kind: 'unauthenticated' }
        }

        const verifiedUser = userResult.data.user
        if (!verifiedUser || verifiedUser.id !== authUser.id) {
          syncTokenCache(null)
          verifiedUserId = null
          return { kind: 'unauthenticated' }
        }

        if (adminResult.error) {
          logError('Failed to verify admin status:', adminResult.error)
          return {
            kind: 'transient',
            message: 'Could not verify admin access right now. Check your connection and retry.',
            cause: adminResult.error
          }
        }

        if (!adminResult.data) {
          verifiedUserId = null
          return { kind: 'unauthorized' }
        }

        verifiedUserId = verifiedUser.id
        return {
          kind: 'ok',
          user: verifiedUser,
          accessToken: session?.access_token ?? null
        }
      } catch (error) {
        if (epoch !== startEpoch || verifySeq !== seq) {
          return { kind: 'unauthenticated' }
        }
        logError('Auth verification failed:', error)
        return {
          kind: 'transient',
          message: 'Authentication check failed. Check your connection and retry.',
          cause: error
        }
      }
    })().finally(() => {
      if (verifyInFlight?.promise === pending) {
        verifyInFlight = null
      }
    })

    verifyInFlight = { userId: authUser.id, promise: pending }
    return pending
  }

  async function getValidAccessToken(): Promise<string> {
    if (cachedAccessToken && cachedTokenExpiresAt - nowSec() > TOKEN_EXPIRY_BUFFER_SEC) {
      return cachedAccessToken
    }
    if (tokenPromise) {
      return tokenPromise
    }

    const startEpoch = epoch
    const pending = (async () => {
      const {
        data: { session },
        error
      } = await ports.auth.getSession()

      if (epoch !== startEpoch) {
        throw new ApiError('Not authenticated', 401)
      }

      if (error && isTransientAuthError(error)) {
        throw error
      }

      if (!session?.access_token) {
        syncTokenCache(null)
        throw new ApiError('Not authenticated', 401)
      }

      syncTokenCache(session)
      return session.access_token
    })().finally(() => {
      if (tokenPromise === pending) {
        tokenPromise = null
      }
    })

    tokenPromise = pending
    return pending
  }

  async function refreshAccessToken(failedToken?: string): Promise<string | null> {
    if (
      failedToken &&
      cachedAccessToken &&
      cachedAccessToken !== failedToken &&
      cachedTokenExpiresAt - nowSec() > TOKEN_EXPIRY_BUFFER_SEC
    ) {
      return cachedAccessToken
    }

    if (refreshPromise) {
      return refreshPromise
    }

    const startEpoch = epoch
    const pending = (async () => {
      try {
        const {
          data: { session },
          error
        } = await ports.auth.refreshSession()

        if (epoch !== startEpoch) {
          return null
        }

        if (error || !session?.access_token) {
          syncTokenCache(null)
          return null
        }

        syncTokenCache(session)
        return session.access_token
      } catch (err) {
        logError('Failed to refresh access token:', err)
        if (epoch === startEpoch) {
          syncTokenCache(null)
        }
        return null
      }
    })().finally(() => {
      if (refreshPromise === pending) {
        refreshPromise = null
      }
    })

    refreshPromise = pending
    return pending
  }

  function executeFetch(
    endpoint: string,
    accessToken: string,
    options?: RequestInit
  ): Promise<Response> {
    return ports.fetch(`${apiUrl}${endpoint}`, {
      ...options,
      headers: {
        ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${accessToken}`,
        ...options?.headers
      }
    })
  }

  async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
    const requestEpoch = epoch
    let accessToken: string
    try {
      accessToken = await getValidAccessToken()
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        emitAuthFailure(401, requestEpoch)
      }
      throw err
    }

    let response = await executeFetch(endpoint, accessToken, options)

    if (response.status === 401 && epoch === requestEpoch) {
      const refreshedToken = await refreshAccessToken(accessToken)
      if (refreshedToken && refreshedToken !== accessToken && epoch === requestEpoch) {
        accessToken = refreshedToken
        response = await executeFetch(endpoint, accessToken, options)
      }
    }

    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      const { message: serverMessage, code } = extractErrorDetails(body)

      if (response.status === 401) {
        emitAuthFailure(401, requestEpoch)
        throw new ApiError(serverMessage || 'Session expired. Sign in again.', 401, code)
      }
      if (response.status === 403) {
        if (isAuthGateForbidden(code, serverMessage)) {
          emitAuthFailure(403, requestEpoch)
        }
        throw new ApiError(serverMessage || 'Admin access required.', 403, code)
      }

      throw new ApiError(serverMessage || `API error: ${response.status}`, response.status, code)
    }

    return response.json() as Promise<T>
  }

  async function signOut(): Promise<void> {
    epoch += 1
    verifySeq += 1
    authFailureEmitted = false
    cachedAccessToken = null
    cachedTokenExpiresAt = 0
    verifiedUserId = null
    tokenPromise = null
    refreshPromise = null
    verifyInFlight = null
    await ports.auth.signOut()
  }

  function onAuthFailure(fn: AuthFailureListener): () => void {
    authFailureListeners.add(fn)
    return () => {
      authFailureListeners.delete(fn)
    }
  }

  return {
    syncSession,
    verifyAdmin,
    resetVerification,
    getValidAccessToken,
    refreshAccessToken,
    request,
    signOut,
    onAuthFailure
  }
}

async function loadSupabase() {
  const { supabase } = await import('@/lib/supabase')
  return supabase
}

export const adminSession: AdminSession = createAdminSession({
  auth: {
    getSession: async () => (await loadSupabase()).auth.getSession(),
    getUser: async () => (await loadSupabase()).auth.getUser(),
    refreshSession: async () => (await loadSupabase()).auth.refreshSession(),
    signOut: async () => (await loadSupabase()).auth.signOut(),
    checkIsAdmin: async (userId: string) => {
      const { data, error } = await (
        await loadSupabase()
      ).rpc('is_admin', {
        check_user_id: userId
      })
      return { data: data as boolean | null, error }
    }
  },
  fetch: (input, init) => globalThis.fetch(input, init),
  apiUrl: API_URL
})
