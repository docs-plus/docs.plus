import type { Session, User } from '@supabase/supabase-js'
import { describe, expect, it } from 'bun:test'

import {
  type AdminSessionPorts,
  ApiError,
  createAdminSession,
  isRetryableAdminError,
  isTransientAuthError,
  PUBLIC_PAGES
} from './adminSession'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeUser(id: string): User {
  return {
    id,
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z'
  }
}

function makeSession(userId: string, accessToken: string, expiresAt: number): Session {
  return {
    access_token: accessToken,
    refresh_token: `refresh-${accessToken}`,
    expires_in: 3600,
    expires_at: expiresAt,
    token_type: 'bearer',
    user: makeUser(userId)
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function createTestHarness(overrides?: {
  now?: number
  apiUrl?: string
  auth?: Partial<AdminSessionPorts['auth']>
  fetch?: AdminSessionPorts['fetch']
}) {
  let now = overrides?.now ?? 1_000_000
  const calls = {
    getSession: 0,
    getUser: 0,
    refreshSession: 0,
    signOut: 0,
    checkIsAdmin: [] as string[],
    fetch: [] as Array<{ input: RequestInfo | URL; init?: RequestInit }>
  }

  const ports: AdminSessionPorts = {
    apiUrl: overrides?.apiUrl ?? 'https://api.test',
    nowSec: () => now,
    auth: {
      getSession: async () => {
        calls.getSession += 1
        return { data: { session: null }, error: null }
      },
      getUser: async () => {
        calls.getUser += 1
        return { data: { user: null }, error: null }
      },
      refreshSession: async () => {
        calls.refreshSession += 1
        return { data: { session: null }, error: null }
      },
      signOut: async () => {
        calls.signOut += 1
        return { error: null }
      },
      checkIsAdmin: async (userId: string) => {
        calls.checkIsAdmin.push(userId)
        return { data: true, error: null }
      },
      ...overrides?.auth
    },
    fetch: async (input, init) => {
      calls.fetch.push({ input, init })
      if (overrides?.fetch) {
        return overrides.fetch(input, init)
      }
      return jsonResponse(200, { ok: true })
    }
  }

  return {
    session: createAdminSession(ports),
    calls,
    setNow: (next: number) => {
      now = next
    }
  }
}

describe('error classification helpers', () => {
  it('classifies retryable admin errors (502/503/504 ApiError or non-ApiError)', () => {
    expect(isRetryableAdminError(new ApiError('bad gateway', 502))).toBe(true)
    expect(isRetryableAdminError(new ApiError('unavailable', 503))).toBe(true)
    expect(isRetryableAdminError(new ApiError('timeout', 504))).toBe(true)
    expect(isRetryableAdminError(new ApiError('unauth', 401))).toBe(false)
    expect(isRetryableAdminError(new ApiError('forbidden', 403))).toBe(false)
    expect(isRetryableAdminError(new ApiError('not found', 404))).toBe(false)
    expect(isRetryableAdminError(new ApiError('internal', 500))).toBe(false)
    expect(isRetryableAdminError(new TypeError('Failed to fetch'))).toBe(true)
  })

  it('classifies transient auth errors (429, 5xx, missing status)', () => {
    expect(isTransientAuthError(null)).toBe(false)
    expect(isTransientAuthError(undefined)).toBe(false)
    expect(isTransientAuthError({ status: 429 })).toBe(true)
    expect(isTransientAuthError({ status: 500 })).toBe(true)
    expect(isTransientAuthError({ status: 503 })).toBe(true)
    expect(isTransientAuthError({})).toBe(true)
    expect(isTransientAuthError({ status: 400 })).toBe(false)
    expect(isTransientAuthError({ status: 401 })).toBe(false)
    expect(isTransientAuthError({ status: 403 })).toBe(false)
  })

  it('exports expected PUBLIC_PAGES', () => {
    expect(PUBLIC_PAGES.has('/login')).toBe(true)
    expect(PUBLIC_PAGES.has('/unauthorized')).toBe(true)
    expect(PUBLIC_PAGES.has('/_error')).toBe(true)
    expect(PUBLIC_PAGES.has('/404')).toBe(true)
    expect(PUBLIC_PAGES.has('/')).toBe(false)
  })
})

describe('token acquisition and caching', () => {
  it('deduplicates concurrent getValidAccessToken calls and reuses fresh cache until 30s margin', async () => {
    const gate = deferred<{ data: { session: Session | null }; error: null }>()
    let getSessionCalls = 0
    const { session, setNow } = createTestHarness({
      now: 1000,
      auth: {
        getSession: async () => {
          getSessionCalls += 1
          if (getSessionCalls === 1) return gate.promise
          return { data: { session: makeSession('u1', 'tok-2', 2000) }, error: null }
        }
      }
    })

    const p1 = session.getValidAccessToken()
    const p2 = session.getValidAccessToken()
    gate.resolve({ data: { session: makeSession('u1', 'tok-1', 1100) }, error: null })

    expect(await Promise.all([p1, p2])).toEqual(['tok-1', 'tok-1'])
    expect(getSessionCalls).toBe(1)

    // Still outside 30s expiry buffer (1100 - 1069 = 31 > 30) -> cache hit
    setNow(1069)
    expect(await session.getValidAccessToken()).toBe('tok-1')
    expect(getSessionCalls).toBe(1)

    // Within 30s expiry buffer (1100 - 1070 = 30) -> re-fetches
    setNow(1070)
    expect(await session.getValidAccessToken()).toBe('tok-2')
    expect(getSessionCalls).toBe(2)
  })

  it('rethrows transient getSession error without emitting auth failure', async () => {
    const transientErr = { status: 503, message: 'Service Unavailable' }
    const failures: Array<401 | 403> = []
    const { session } = createTestHarness({
      auth: {
        getSession: async () => ({ data: { session: null }, error: transientErr })
      }
    })
    session.onAuthFailure((status) => failures.push(status))

    await expect(session.request('/api/admin/overview')).rejects.toEqual(transientErr)
    expect(failures).toEqual([])
  })
})

describe('request transport, burst-401 recovery, and auth failure deduplication', () => {
  it('attaches Bearer token and sets Content-Type only when body is defined', async () => {
    const { session, calls } = createTestHarness({ now: 1000 })
    session.syncSession(makeSession('u1', 'tok-1', 2000))

    await session.request('/api/admin/overview')
    await session.request('/api/admin/users/u1', {
      method: 'PUT',
      body: JSON.stringify({ grant: true })
    })

    expect(calls.fetch).toHaveLength(2)
    expect(calls.fetch[0]?.input).toBe('https://api.test/api/admin/overview')
    expect(calls.fetch[0]?.init?.headers).toEqual({ Authorization: 'Bearer tok-1' })
    expect(calls.fetch[1]?.init?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-1'
    })
  })

  it('deduplicates concurrent 401 refresh and reuses refreshed token for late 401s (burst-401 race)', async () => {
    const refreshGate = deferred<{ data: { session: Session | null }; error: null }>()
    const lateReqGate = deferred<Response>()
    let refreshCalls = 0

    const { session } = createTestHarness({
      now: 1000,
      auth: {
        refreshSession: async () => {
          refreshCalls += 1
          return refreshGate.promise
        }
      },
      fetch: async (input, init) => {
        const authHeader = (init?.headers as Record<string, string>)?.Authorization
        if (String(input).endsWith('/late') && authHeader === 'Bearer tok-old') {
          return lateReqGate.promise
        }
        if (authHeader === 'Bearer tok-old') {
          return jsonResponse(401, { error: 'Expired' })
        }
        if (authHeader === 'Bearer tok-new') {
          return jsonResponse(200, { path: String(input) })
        }
        return jsonResponse(500, { error: 'Unexpected token' })
      }
    })
    session.syncSession(makeSession('u1', 'tok-old', 2000))

    // Start 3 concurrent requests with tok-old: 2 fail 401 immediately, 1 fails 401 AFTER refresh settles
    const req1 = session.request<{ path: string }>('/r1')
    const req2 = session.request<{ path: string }>('/r2')
    const lateReq = session.request<{ path: string }>('/late')

    refreshGate.resolve({ data: { session: makeSession('u1', 'tok-new', 5000) }, error: null })
    expect(await req1).toEqual({ path: 'https://api.test/r1' })
    expect(await req2).toEqual({ path: 'https://api.test/r2' })
    expect(refreshCalls).toBe(1)

    // Now the late request receives its 401 after refreshPromise has already settled and cleared.
    lateReqGate.resolve(jsonResponse(401, { error: 'Expired' }))
    expect(await lateReq).toEqual({ path: 'https://api.test/late' })
    // Must reuse newly cached tok-new instead of calling refreshSession() again!
    expect(refreshCalls).toBe(1)
  })

  it('does not retry when refresh returns the same token and emits deduplicated 401 failure', async () => {
    let fetchCount = 0
    const failures: Array<401 | 403> = []

    const { session } = createTestHarness({
      now: 1000,
      auth: {
        refreshSession: async () => ({
          data: { session: makeSession('u1', 'tok-same', 5000) },
          error: null
        })
      },
      fetch: async () => {
        fetchCount += 1
        return jsonResponse(401, { error: 'Still expired', code: 'TOKEN_EXPIRED' })
      }
    })
    session.syncSession(makeSession('u1', 'tok-same', 2000))
    const unsubscribe = session.onAuthFailure((status) => failures.push(status))

    const results = await Promise.allSettled([session.request('/a'), session.request('/b')])
    expect(fetchCount).toBe(2)
    expect(results[0]?.status).toBe('rejected')
    expect(results[1]?.status).toBe('rejected')
    if (results[0]?.status === 'rejected') {
      expect(results[0].reason).toBeInstanceOf(ApiError)
      expect((results[0].reason as ApiError).status).toBe(401)
      expect((results[0].reason as ApiError).code).toBe('TOKEN_EXPIRED')
    }
    expect(failures).toEqual([401])

    // Unsubscribe prevents further callbacks even after re-arming with a new session
    unsubscribe()
    session.syncSession(makeSession('u1', 'tok-fresh', 5000))
    await expect(session.request('/c')).rejects.toBeInstanceOf(ApiError)
    expect(failures).toEqual([401])
  })

  it('only emits 403 auth failure for auth-gate codes/messages, not domain 403s', async () => {
    const failures: Array<401 | 403> = []
    let mode: 'domain' | 'admin-code' | 'connected-app' | 'message' = 'domain'

    const { session } = createTestHarness({
      now: 1000,
      fetch: async () => {
        if (mode === 'domain') {
          return jsonResponse(403, { error: 'Cannot lock ownerless pad', code: 'PAD_OWNERLESS' })
        }
        if (mode === 'admin-code') {
          return jsonResponse(403, {
            error: { message: 'Forbidden', code: 'ADMIN_ACCESS_REQUIRED' }
          })
        }
        if (mode === 'connected-app') {
          return jsonResponse(403, { error: 'Forbidden', code: 'CONNECTED_APP_FORBIDDEN' })
        }
        return jsonResponse(403, { error: 'Admin access required' })
      }
    })
    session.onAuthFailure((status) => failures.push(status))

    // Domain 403 must NOT emit onAuthFailure or clear cached token
    session.syncSession(makeSession('u1', 'tok-1', 2000))
    await expect(session.request('/doc')).rejects.toMatchObject({
      status: 403,
      code: 'PAD_OWNERLESS'
    })
    expect(failures).toEqual([])
    expect(await session.getValidAccessToken()).toBe('tok-1')

    // ADMIN_ACCESS_REQUIRED emits 403
    mode = 'admin-code'
    await expect(session.request('/doc')).rejects.toMatchObject({
      status: 403,
      code: 'ADMIN_ACCESS_REQUIRED'
    })
    expect(failures).toEqual([403])

    // Re-arm and verify CONNECTED_APP_FORBIDDEN emits 403
    session.syncSession(makeSession('u1', 'tok-2', 2000))
    mode = 'connected-app'
    await expect(session.request('/doc')).rejects.toMatchObject({
      status: 403,
      code: 'CONNECTED_APP_FORBIDDEN'
    })
    expect(failures).toEqual([403, 403])

    // Re-arm and verify exact message 'Admin access required' emits 403
    session.syncSession(makeSession('u1', 'tok-3', 2000))
    mode = 'message'
    await expect(session.request('/doc')).rejects.toMatchObject({
      status: 403,
      message: 'Admin access required'
    })
    expect(failures).toEqual([403, 403, 403])
  })
})

describe('signOut epoch guard', () => {
  it('clears cache/verified ID before calling ports.auth.signOut and suppresses stale in-flight 401/403', async () => {
    const fetchGate = deferred<Response>()
    const signOutGate = deferred<void>()
    const failures: Array<401 | 403> = []
    let refreshCalls = 0
    let signOutStarted = false

    const { session, calls } = createTestHarness({
      now: 1000,
      auth: {
        refreshSession: async () => {
          refreshCalls += 1
          return { data: { session: makeSession('u1', 'tok-2', 5000) }, error: null }
        },
        signOut: async () => {
          signOutStarted = true
          await signOutGate.promise
          return { error: null }
        }
      },
      fetch: async () => fetchGate.promise
    })
    session.onAuthFailure((status) => failures.push(status))

    // Verify admin first so verifiedUserId is populated
    const verified = await session.verifyAdmin(makeSession('u1', 'tok-1', 2000))
    expect(verified.kind).toBe('ok')
    expect(calls.checkIsAdmin).toEqual(['u1'])

    // Launch an in-flight request
    const inFlightReq = session.request('/api/admin/overview')

    // Start signOut before ports.auth.signOut finishes
    const signOutPromise = session.signOut()
    expect(signOutStarted).toBe(true)

    // Stale 401 arrives during signOut -> must NOT refresh and must NOT emit auth failure
    fetchGate.resolve(jsonResponse(401, { error: 'Expired' }))
    await expect(inFlightReq).rejects.toMatchObject({ status: 401 })
    expect(refreshCalls).toBe(0)
    expect(failures).toEqual([])

    signOutGate.resolve()
    await signOutPromise

    // verifiedUserId was cleared by signOut, so re-verifying u1 runs checkIsAdmin again
    await session.verifyAdmin(makeSession('u1', 'tok-3', 3000))
    expect(calls.checkIsAdmin).toEqual(['u1', 'u1'])
  })
})

describe('verifyAdmin single-flight, precedence, and resilience', () => {
  it('shares single-flight per userId and does not drop a concurrent switch to another userId', async () => {
    const adminGateA = deferred<{ data: boolean; error: null }>()
    const adminGateB = deferred<{ data: boolean; error: null }>()
    const checkedUsers: string[] = []

    const { session } = createTestHarness({
      now: 1000,
      auth: {
        checkIsAdmin: async (userId) => {
          checkedUsers.push(userId)
          if (userId === 'user-a') return adminGateA.promise
          return adminGateB.promise
        }
      }
    })

    const sA = makeSession('user-a', 'tok-a', 2000)
    const sB = makeSession('user-b', 'tok-b', 2000)

    // Two concurrent calls for user-a share 1 RPC
    const pA1 = session.verifyAdmin(sA)
    const pA2 = session.verifyAdmin(sA)
    expect(checkedUsers).toEqual(['user-a'])

    // Concurrent SIGNED_IN for user-b is NOT dropped!
    const pB = session.verifyAdmin(sB)
    expect(checkedUsers).toEqual(['user-a', 'user-b'])

    // Even if user-a resolves AFTER user-b started, user-a cannot overwrite user-b's verification
    adminGateB.resolve({ data: true, error: null })
    const resB = await pB
    expect(resB).toMatchObject({ kind: 'ok', user: { id: 'user-b' }, accessToken: 'tok-b' })

    adminGateA.resolve({ data: true, error: null })
    expect(await pA1).toEqual({ kind: 'unauthenticated' })
    expect(await pA2).toEqual({ kind: 'unauthenticated' })

    // Fast path is active for user-b (zero extra RPCs)
    const fastB = await session.verifyAdmin(sB)
    expect(fastB).toMatchObject({ kind: 'ok', user: { id: 'user-b' } })
    expect(checkedUsers).toEqual(['user-a', 'user-b'])

    // resetVerification forces fresh check
    session.resetVerification()
    const pB2 = session.verifyAdmin(sB)
    expect(checkedUsers).toEqual(['user-a', 'user-b', 'user-b'])
    expect(await pB2).toMatchObject({ kind: 'ok', user: { id: 'user-b' } })
  })

  it('evaluates userResult strictly before adminResult (revoked session -> unauthenticated, not unauthorized)', async () => {
    const { session } = createTestHarness({
      now: 1000,
      auth: {
        getUser: async () => ({
          data: { user: null },
          error: { status: 401, message: 'Session revoked' }
        }),
        checkIsAdmin: async () => ({ data: false, error: null })
      }
    })

    const outcome = await session.verifyAdmin(makeSession('u1', 'tok-1', 2000), {
      checkRevocation: true
    })
    expect(outcome).toEqual({ kind: 'unauthenticated' })
  })

  it('returns transient outcome without kicking to login on 503 getUser or checkIsAdmin error', async () => {
    let failStage: 'getUser' | 'checkIsAdmin' | 'none' = 'getUser'

    const { session } = createTestHarness({
      now: 1000,
      auth: {
        getUser: async () => {
          if (failStage === 'getUser') {
            return { data: { user: null }, error: { status: 503, message: 'Upstream timeout' } }
          }
          return { data: { user: makeUser('u1') }, error: null }
        },
        checkIsAdmin: async () => {
          if (failStage === 'checkIsAdmin') {
            return { data: null, error: new Error('PostgREST unavailable') }
          }
          return { data: false, error: null }
        }
      }
    })

    const s1 = makeSession('u1', 'tok-1', 2000)

    const t1 = await session.verifyAdmin(s1, { checkRevocation: true })
    expect(t1.kind).toBe('transient')
    // Token cache remains intact after transient error
    expect(await session.getValidAccessToken()).toBe('tok-1')

    failStage = 'checkIsAdmin'
    const t2 = await session.verifyAdmin(s1, { checkRevocation: true })
    expect(t2.kind).toBe('transient')

    failStage = 'none'
    const unauthz = await session.verifyAdmin(s1, { checkRevocation: true })
    expect(unauthz).toEqual({ kind: 'unauthorized' })
  })

  it('clears verifiedUserId when syncSession receives null or a different user', async () => {
    const { session, calls } = createTestHarness({ now: 1000 })
    const s1 = makeSession('u1', 'tok-1', 2000)

    await session.verifyAdmin(s1)
    expect(calls.checkIsAdmin).toEqual(['u1'])

    // Same user token refresh preserves verifiedUserId
    session.syncSession(makeSession('u1', 'tok-1-refreshed', 3000))
    await session.verifyAdmin(makeSession('u1', 'tok-1-refreshed', 3000))
    expect(calls.checkIsAdmin).toEqual(['u1'])

    // Different user clears verifiedUserId
    session.syncSession(makeSession('u2', 'tok-2', 3000))
    await session.verifyAdmin(s1)
    expect(calls.checkIsAdmin).toEqual(['u1', 'u1'])
  })

  it('cancels mismatched in-flight verifyAdmin on cross-tab syncSession(null) without populating verifiedUserId', async () => {
    const adminGate = deferred<{ data: boolean; error: null }>()
    let checkCalls = 0

    const { session } = createTestHarness({
      now: 1000,
      auth: {
        checkIsAdmin: async () => {
          checkCalls += 1
          if (checkCalls === 1) return adminGate.promise
          return { data: true, error: null }
        }
      }
    })

    const s1 = makeSession('u1', 'tok-1', 2000)
    const inFlight = session.verifyAdmin(s1)
    expect(checkCalls).toBe(1)

    // Cross-tab SIGNED_OUT invokes syncSession(null) while verifyAdmin(u1) is still in flight
    session.syncSession(null)

    // Stale verification resolves after sign-out -> must NOT populate verifiedUserId
    adminGate.resolve({ data: true, error: null })
    expect(await inFlight).toEqual({ kind: 'unauthenticated' })

    // Re-verifying u1 later must run a fresh checkIsAdmin RPC (proving verifiedUserId stayed null)
    const reVerified = await session.verifyAdmin(makeSession('u1', 'tok-2', 3000))
    expect(reVerified).toMatchObject({ kind: 'ok', user: { id: 'u1' }, accessToken: 'tok-2' })
    expect(checkCalls).toBe(2)
  })
})
