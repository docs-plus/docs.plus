import { createHash } from 'node:crypto'

import type { Context, MiddlewareHandler, Next } from 'hono'

import { config } from '../../config/env'
import { type TokenVerifyOutcome, verifySupabaseTokenOutcome } from '../../lib/auth'
import { clientAddress } from '../../lib/clientAddress'
import { decodeJwtClaims } from '../../lib/jwtClaims'
import { adminLogger } from '../../lib/logger'
import { createRateLimitPolicy } from '../../lib/rateLimitPolicy'
import { getRedisClient } from '../../lib/redis'
import { createSingleFlight } from '../../lib/singleFlight'
import { getServiceRoleClient } from '../../lib/supabase'
import { isUuid } from '../../lib/uuid'
import { TIMED_OUT, withinTimeout } from '../../lib/withinTimeout'
import type { AdminAuditMeta } from '../../types/hono.types'
import type { RedisClient } from '../../types/redis.types'

// Per-admin buckets keep admin reads/mutations independent from the public IP limiter.
// Mutations fail closed when Redis is unavailable so sensitive actions cannot run unthrottled.
const ADMIN_READ_LIMIT_POINTS = 300
const ADMIN_READ_LIMIT_DURATION_S = 15 * 60
const ADMIN_MUTATION_LIMIT_POINTS = 60
const ADMIN_MUTATION_LIMIT_DURATION_S = 15 * 60
const ADMIN_AUTH_FAIL_LIMIT_POINTS = 60
const ADMIN_AUTH_FAIL_LIMIT_DURATION_S = 15 * 60
const ADMIN_AUTH_FAIL_METRIC_BUCKET = 'admin-auth-fail'
const ADMIN_AUTH_VERIFY_DEADLINE_MS = 5_000

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

export interface AdminUsersClient {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: string
      ) => {
        maybeSingle: () => PromiseLike<{ data: { user_id: string } | null; error: unknown }>
      }
    }
  }
}

export interface AdminAuthDeps {
  isProduction: boolean
  adminOriginAllowlist: readonly string[]
  verifyToken: typeof verifySupabaseTokenOutcome
  getSupabaseClient: () => AdminUsersClient | null
  getRedisClient: () => RedisClient | null
  nowSec: () => number
  verifyDeadlineMs: number
}

type AdminLookupResult =
  { kind: 'ok'; isAdmin: boolean } | { kind: 'timeout' } | { kind: 'error'; error: unknown }

interface AdminVerifyResult {
  outcome: TokenVerifyOutcome
  adminLookup: AdminLookupResult
}

/** Attach structured audit fields from a mutating admin handler for Loki shipping. */
export function setAdminAuditMeta(c: Context, meta: AdminAuditMeta): void {
  c.set('adminAudit', meta)
}

/**
 * Create a fail-closed per-admin rate limiter for high-abuse routes (e.g. outbound email resend).
 * Returns 503 when Redis is absent or unreachable; retries Redis lookup until available.
 */
export function createFailClosedAdminLimiter(opts: {
  points: number
  duration: number
  keyPrefix: string
  getRedisClient?: () => RedisClient | null
}): MiddlewareHandler {
  const policy = createRateLimitPolicy({
    points: opts.points,
    duration: opts.duration,
    keyPrefix: opts.keyPrefix,
    redis: opts.getRedisClient ?? (() => getRedisClient()),
    onUnavailable: 'fail-closed'
  })

  return async (c: Context, next: Next) => {
    const userId = c.get('userId') as string | undefined
    if (!userId) return c.json({ error: 'Admin authentication required' }, 401)
    const decision = await policy.consume(userId)
    if (decision.kind === 'unavailable') {
      return c.json({ error: 'Rate limiter unavailable; retry shortly' }, 503)
    }
    if (decision.kind === 'limited') {
      c.header('Retry-After', decision.retryAfter.toString())
      return c.json({ error: 'Too many admin requests; try again later' }, 429)
    }
    return next()
  }
}

export function createAdminAuthMiddleware(deps?: Partial<AdminAuthDeps>): MiddlewareHandler {
  const isProduction = deps?.isProduction ?? config.app.env === 'production'
  const adminOriginAllowlist = deps?.adminOriginAllowlist ?? config.security.adminOriginAllowlist
  const verifyToken: typeof verifySupabaseTokenOutcome =
    deps?.verifyToken ?? ((token, opts) => verifySupabaseTokenOutcome(token, opts))
  const resolveSupabaseClient = deps?.getSupabaseClient ?? (() => getServiceRoleClient())
  const resolveRedisClient = deps?.getRedisClient ?? (() => getRedisClient())
  const nowSec = deps?.nowSec ?? (() => Math.floor(Date.now() / 1000))
  const verifyDeadlineMs = deps?.verifyDeadlineMs ?? ADMIN_AUTH_VERIFY_DEADLINE_MS

  const readAuthFlight = createSingleFlight<AdminVerifyResult>()

  const readLimiter = createRateLimitPolicy({
    points: ADMIN_READ_LIMIT_POINTS,
    duration: ADMIN_READ_LIMIT_DURATION_S,
    keyPrefix: 'rl-admin-read',
    redis: resolveRedisClient,
    onUnavailable: 'fail-open',
    whenNoRedis: 'fail-open'
  })

  const mutationLimiter = createRateLimitPolicy({
    points: ADMIN_MUTATION_LIMIT_POINTS,
    duration: ADMIN_MUTATION_LIMIT_DURATION_S,
    keyPrefix: 'rl-admin-write',
    redis: resolveRedisClient,
    onUnavailable: isProduction ? 'fail-closed' : 'fail-open',
    whenNoRedis: isProduction ? 'fail-closed' : 'fail-open'
  })

  const authFailLimiter = createRateLimitPolicy({
    points: ADMIN_AUTH_FAIL_LIMIT_POINTS,
    duration: ADMIN_AUTH_FAIL_LIMIT_DURATION_S,
    keyPrefix: 'rl-admin-auth-fail',
    metricBucket: ADMIN_AUTH_FAIL_METRIC_BUCKET,
    redis: resolveRedisClient,
    onUnavailable: 'fail-open',
    whenNoRedis: 'fail-open'
  })

  const recordAuthFail = async (ip: string | null): Promise<void> => {
    if (ip === null) return
    await authFailLimiter.consume(ip)
  }

  return async (c: Context, next: Next) => {
    // 1. Reject browser requests from public app origins (e.g. https://docs.plus) in production.
    if (isProduction) {
      const origin = c.req.header('Origin')
      if (origin && !adminOriginAllowlist.includes(origin)) {
        return c.json(
          { error: 'Origin not allowed for admin routes', code: 'ORIGIN_NOT_ALLOWED' },
          403
        )
      }
    }

    // 2. Pre-auth per-IP failed-auth check (read-only; valid calls spend nothing).
    const ip = clientAddress(c)
    if (ip !== null) {
      const failCheck = await authFailLimiter.check(ip)
      if (failCheck.kind === 'limited') {
        c.header('Retry-After', failCheck.retryAfter.toString())
        return c.json({ error: 'Too many failed authentication attempts; try again later' }, 429)
      }
    }

    // 3. Bearer extraction.
    const authHeader = c.req.header('Authorization')
    if (!authHeader?.startsWith('Bearer ')) {
      await recordAuthFail(ip)
      return c.json({ error: 'Authorization header required' }, 401)
    }

    const token = authHeader.slice(7)

    // 4. Single-decode JWT pre-gate: refuse malformed, non-UUID sub, missing/non-numeric exp, or expired tokens.
    const claims = decodeJwtClaims(token)
    if (
      !claims ||
      typeof claims.sub !== 'string' ||
      !isUuid(claims.sub) ||
      typeof claims.exp !== 'number' ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= nowSec()
    ) {
      await recordAuthFail(ip)
      return c.json({ error: 'Invalid or expired token' }, 401)
    }

    // 5. A connected app must never get admin power; reject before any upstream call.
    if (claims.client_id !== undefined) {
      await recordAuthFail(ip)
      return c.json(
        { error: 'Connected apps cannot use admin routes', code: 'CONNECTED_APP_FORBIDDEN' },
        403
      )
    }

    // 6. Fail fast on missing Supabase service-role config before any network call.
    const supabase = resolveSupabaseClient()
    if (!supabase) {
      adminLogger.error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not configured')
      return c.json({ error: 'Server configuration error' }, 500)
    }

    const claimedSub = claims.sub
    const isMutation = c.req.method !== 'GET' && c.req.method !== 'HEAD'

    const lookupAdmin = async (): Promise<AdminLookupResult> => {
      try {
        const raced = await withinTimeout(
          Promise.resolve(
            supabase.from('admin_users').select('user_id').eq('user_id', claimedSub).maybeSingle()
          ),
          verifyDeadlineMs
        )
        if (raced === TIMED_OUT) return { kind: 'timeout' }
        if (raced.error) return { kind: 'error', error: raced.error }
        return { kind: 'ok', isAdmin: Boolean(raced.data) }
      } catch (error) {
        return { kind: 'error', error }
      }
    }

    // 7. Parallel live verification + admin_users lookup; pure result so read bursts can coalesce.
    const runVerify = async (): Promise<AdminVerifyResult> => {
      const [outcome, adminLookup] = await Promise.all([
        verifyToken(token, { bypassCache: true, deadlineMs: verifyDeadlineMs }),
        lookupAdmin()
      ])
      return { outcome, adminLookup }
    }

    try {
      const { outcome, adminLookup } = isMutation
        ? await runVerify()
        : await readAuthFlight(sha256Hex(token), runVerify)

      // 8. Evaluate GoTrue outcome strictly before admin_users (no enumeration oracle).
      if (outcome.kind === 'unavailable') {
        return c.json({ error: 'Auth service temporarily unavailable' }, 503)
      }
      if (outcome.kind === 'invalid') {
        await recordAuthFail(ip)
        return c.json({ error: 'Invalid or expired token' }, 401)
      }
      if (outcome.kind !== 'user') {
        const _exhaustive: never = outcome
        return _exhaustive
      }

      const user = outcome.user
      if (user.sub !== claimedSub) {
        adminLogger.warn(
          { claimedSub, verifiedSub: user.sub },
          'Verified token subject did not match JWT sub claim'
        )
        await recordAuthFail(ip)
        return c.json({ error: 'Invalid or expired token' }, 401)
      }

      if (adminLookup.kind === 'timeout') {
        adminLogger.error({ timeoutMs: verifyDeadlineMs }, 'Admin status lookup timed out')
        return c.json({ error: 'Failed to verify admin status' }, 500)
      }
      if (adminLookup.kind === 'error') {
        adminLogger.error({ err: adminLookup.error }, 'Failed to check admin status')
        return c.json({ error: 'Failed to verify admin status' }, 500)
      }
      if (!adminLookup.isAdmin) {
        await recordAuthFail(ip)
        return c.json({ error: 'Admin access required', code: 'ADMIN_ACCESS_REQUIRED' }, 403)
      }

      // 9. Attach verified identity to Hono context.
      c.set('user', user)
      c.set('userId', user.sub)

      // 10. Per-admin rate limit (separate from public IP global limiter; outside single-flight).
      const activeLimiter = isMutation ? mutationLimiter : readLimiter
      const limitDecision = await activeLimiter.consume(user.sub)
      if (limitDecision.kind === 'limited') {
        c.header('Retry-After', limitDecision.retryAfter.toString())
        return c.json({ error: 'Too many admin requests; try again later' }, 429)
      }
      if (limitDecision.kind === 'unavailable') {
        return c.json({ error: 'Rate limiter unavailable; retry shortly' }, 503)
      }

      // 11. Proceed and ship structured mutation audit logs to Loki via Alloy.
      await next()

      if (isMutation) {
        const auditMeta = c.get('adminAudit') as AdminAuditMeta | undefined
        adminLogger.info(
          {
            event: 'admin.audit',
            actorId: user.sub,
            method: c.req.method,
            path: c.req.path,
            status: c.res.status,
            requestId: c.get('requestId'),
            ...(auditMeta
              ? {
                  action: auditMeta.action,
                  targetType: auditMeta.targetType,
                  targetId: auditMeta.targetId,
                  count: auditMeta.count,
                  diff: auditMeta.diff,
                  reason: auditMeta.reason
                }
              : {})
          },
          'Admin action'
        )
      }
    } catch (error) {
      adminLogger.error({ err: error }, 'Admin auth middleware error')
      return c.json({ error: 'Authentication failed' }, 500)
    }
  }
}

export const adminAuthMiddleware = createAdminAuthMiddleware()
