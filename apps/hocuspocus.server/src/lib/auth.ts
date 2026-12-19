import { timingSafeEqual } from 'node:crypto'

import { isAuthRetryableFetchError } from '@supabase/supabase-js'
import { Gauge } from 'prom-client'

import { config } from '../config/env'
import { jwtLogger } from './logger'
import { authTokenCacheLookupsTotal, register } from './metrics/registry'
import { getAnonClient } from './supabase'
import { TIMED_OUT, withinTimeout } from './withinTimeout'

export interface SupabaseUser {
  sub: string
  email?: string
  is_anonymous?: boolean
  user_metadata?: {
    full_name?: string
    name?: string
    avatar_url?: string
    c_avatar_url?: string | null
    avatar_updated_at?: string | null
  }
}

export type TokenVerifyOutcome =
  | { kind: 'user'; user: SupabaseUser }
  | { kind: 'invalid' }
  | { kind: 'unavailable'; cause?: unknown }

type AuthGetUser = (token: string) => Promise<{
  data: {
    user: {
      id: string
      email?: string
      is_anonymous?: boolean
      user_metadata?: unknown
    } | null
  }
  error: { status?: number; message?: string } | null
}>

export type VerifyTokenOptions = {
  /** Test seam — production always uses the anon Supabase client. */
  getUser?: AuthGetUser
  /**
   * auth-js `getUser` takes no signal, so a timer race bounds it.
   * A timeout reads as unavailable.
   */
  deadlineMs?: number
  /** Skip positive token cache (required for privileged admin routes). */
  bypassCache?: boolean
}

/** auth-js RETURNS (not throws) AuthError for 429/5xx/network — treat those as unavailable. */
export function isTransientAuthFailure(error: { status?: number } | null | undefined): boolean {
  if (error == null) return false
  const status = error.status
  return isAuthRetryableFetchError(error) || status == null || status === 429 || status >= 500
}

// Short-TTL cache: verifying a Supabase JWT is a network round-trip, and WS
// reconnect storms re-verify the same token repeatedly. 60s of staleness on a
// revoked token is an accepted trade for not hammering Supabase Auth.
const TOKEN_CACHE_TTL_MS = 60_000
// Negative results expire faster: a revoked/refreshed token is a different string,
// so a short window only suppresses re-verifying the exact same dead token.
const NEG_TOKEN_CACHE_TTL_MS = 30_000
// The cap holds 1000 tokens per replica. Past it `cacheSet` drops the oldest entry
// rather than clearing the whole map, so a full cache still serves every survivor.
// Raise the number only when the gauge below shows real saturation in production.
export const MAX_TOKEN_CACHE = 1000
const tokenCache = new Map<string, { user: SupabaseUser | null; expiresAt: number }>()
const inFlight = new Map<string, Promise<TokenVerifyOutcome>>()

// Defined beside the Map so a process without this cache publishes no sample at
// all. Registered in metrics/registry.ts it reported 0 from the worker, which never imports
// this file, and a constant 0 reads as an empty cache. Clear any stale registration first
// so Bun test module re-evaluation after `mock.module('./supabase')` rebinds `collect()`
// to the active `tokenCache` Map instead of throwing on duplicate metric registration.
register.removeSingleMetric('auth_token_cache_size')
export const authTokenCacheSize = new Gauge({
  name: 'auth_token_cache_size',
  help: 'Supabase access tokens currently held in the verification cache',
  registers: [register],
  collect() {
    this.set(tokenCache.size)
  }
})

function cacheSet(token: string, user: SupabaseUser | null, ttlMs: number): void {
  // Clearing the whole map made every signed-in person re-verify at once. That
  // hammers Supabase Auth on a reconnect storm. The delete comes first because an
  // expired token is still present here. Without it the size check would evict an
  // unrelated entry, and a token in active use would stay first in line forever.
  tokenCache.delete(token)
  if (tokenCache.size >= MAX_TOKEN_CACHE) {
    const oldest = tokenCache.keys().next().value
    if (oldest !== undefined) tokenCache.delete(oldest)
  }
  tokenCache.set(token, { user, expiresAt: Date.now() + ttlMs })
}

/**
 * Verify a Supabase access token (cached). Returns a discriminated outcome so
 * callers map unavailable vs invalid without try/catch ladders.
 */
export const verifySupabaseTokenOutcome = async (
  token: string,
  opts?: VerifyTokenOptions
): Promise<TokenVerifyOutcome> => {
  const bypassCache = opts?.bypassCache === true
  const now = Date.now()
  if (!bypassCache) {
    const cached = tokenCache.get(token)
    if (cached && cached.expiresAt > now) {
      authTokenCacheLookupsTotal.inc({ result: 'hit' })
      return cached.user ? { kind: 'user', user: cached.user } : { kind: 'invalid' }
    }
    // Counted before the call, so an expired entry reads as a miss like an absent one.
    // Bypass callers skip the cache deliberately and must not pollute cache miss metrics.
    authTokenCacheLookupsTotal.inc({ result: 'miss' })
  }

  const getUser: AuthGetUser =
    opts?.getUser ??
    (async (accessToken) => {
      const supabase = getAnonClient()
      if (!supabase) {
        jwtLogger.error('Supabase anon client not configured')
        return { data: { user: null }, error: null }
      }
      return supabase.auth.getUser(accessToken)
    })

  // Privileged callers bypass both the cache and the shared in-flight map so a
  // revoked token cannot ride a concurrent cached lookup.
  const call = bypassCache
    ? fetchTokenOutcome(token, getUser, { cachePositive: false })
    : (() => {
        // A reconnect burst verifies one token many times before the first answer is
        // cached. Later callers join the one Auth call in flight. Each caller's own deadline
        // races outside it, so a short deadline never ends a caller without one early.
        let shared = inFlight.get(token)
        if (!shared) {
          shared = fetchTokenOutcome(token, getUser, { cachePositive: true }).finally(() =>
            inFlight.delete(token)
          )
          inFlight.set(token, shared)
        }
        return shared
      })()

  const deadlineMs = opts?.deadlineMs
  if (deadlineMs == null) return call

  // The timeout caches nothing and leaves the shared call running (#596).
  const raced = await withinTimeout(call, deadlineMs)
  if (raced === TIMED_OUT) {
    const error = new Error(`Token verification exceeded ${deadlineMs} ms`)
    jwtLogger.error({ err: error }, 'Error verifying token')
    return { kind: 'unavailable', cause: error }
  }
  return raced
}

async function fetchTokenOutcome(
  token: string,
  getUser: AuthGetUser,
  { cachePositive }: { cachePositive: boolean }
): Promise<TokenVerifyOutcome> {
  try {
    const {
      data: { user },
      error
    } = await getUser(token)

    if (error || !user) {
      jwtLogger.warn({ error }, 'Token verification failed')
      if (error != null && isTransientAuthFailure(error)) {
        return { kind: 'unavailable', cause: error }
      }
      if (error != null) cacheSet(token, null, NEG_TOKEN_CACHE_TTL_MS)
      return { kind: 'invalid' }
    }

    const result: SupabaseUser = {
      sub: user.id,
      email: user.email,
      is_anonymous: user.is_anonymous,
      user_metadata: user.user_metadata as SupabaseUser['user_metadata']
    }

    if (cachePositive) cacheSet(token, result, TOKEN_CACHE_TTL_MS)
    jwtLogger.debug({ userId: user.id }, 'Token verified')
    return { kind: 'user', user: result }
  } catch (error) {
    // getUser threw rather than returning an AuthError. auth-js returns network
    // errors, so only an unexpected throw lands here.
    jwtLogger.error({ err: error }, 'Error verifying token')
    return { kind: 'unavailable', cause: error }
  }
}

/**
 * Service-role gate for internal email/push endpoints. Constant-time key match;
 * fails closed when the key is unset so a misconfigured env can't open the relay.
 */
export function verifyServiceRole(authHeader: string | undefined): boolean {
  const serviceRoleKey = config.supabase.serviceRoleKey
  if (!serviceRoleKey) return false

  if (!authHeader) return false

  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader
  return constantTimeEqual(token, serviceRoleKey)
}

function constantTimeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a)
  const bBuf = Buffer.from(b)
  if (aBuf.length !== bBuf.length) return false
  return timingSafeEqual(aBuf, bBuf)
}
