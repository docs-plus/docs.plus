import type { Context, Next } from 'hono'
import { RateLimiterRedis } from 'rate-limiter-flexible'

import { config } from '../../config/env'
import { verifySupabaseTokenOutcome } from '../../lib/auth'
import { consumeWithin } from '../../lib/consumeWithin'
import { isConnectedAppToken, isJwtExpired } from '../../lib/jwtClaims'
import { adminLogger } from '../../lib/logger'
import { getRedisClient } from '../../lib/redis'
import type { AdminAuditMeta } from '../../types/hono.types'
import { getSupabaseClient } from '../utils/supabase'

// Per-admin buckets keep admin reads/mutations independent from the public IP limiter.
// Mutations fail closed when Redis is unavailable so sensitive actions cannot run unthrottled.
const ADMIN_READ_LIMIT_POINTS = 300
const ADMIN_READ_LIMIT_DURATION_S = 15 * 60
const ADMIN_MUTATION_LIMIT_POINTS = 60
const ADMIN_MUTATION_LIMIT_DURATION_S = 15 * 60

let readLimiter: RateLimiterRedis | null | undefined
let mutationLimiter: RateLimiterRedis | null | undefined

function getAdminLimiters() {
  if (readLimiter !== undefined) return { readLimiter, mutationLimiter }
  const storeClient = getRedisClient()
  if (!storeClient) {
    readLimiter = null
    mutationLimiter = null
    return { readLimiter, mutationLimiter }
  }
  readLimiter = new RateLimiterRedis({
    storeClient,
    points: ADMIN_READ_LIMIT_POINTS,
    duration: ADMIN_READ_LIMIT_DURATION_S,
    keyPrefix: 'rl-admin-read',
    execEvenly: false
  })
  mutationLimiter = new RateLimiterRedis({
    storeClient,
    points: ADMIN_MUTATION_LIMIT_POINTS,
    duration: ADMIN_MUTATION_LIMIT_DURATION_S,
    keyPrefix: 'rl-admin-write',
    execEvenly: false
  })
  return { readLimiter, mutationLimiter }
}

/** Attach structured audit fields from a mutating admin handler for Loki shipping. */
export function setAdminAuditMeta(c: Context, meta: AdminAuditMeta): void {
  c.set('adminAudit', meta)
}

/**
 * Create a fail-closed per-admin rate limiter for high-abuse routes (e.g. outbound email resend).
 * Returns 503 when Redis is absent or unreachable.
 */
export function createFailClosedAdminLimiter(opts: {
  points: number
  duration: number
  keyPrefix: string
}) {
  let limiter: RateLimiterRedis | null | undefined
  return async (c: Context, next: Next) => {
    const userId = c.get('userId') as string | undefined
    if (!userId) return c.json({ error: 'Admin authentication required' }, 401)
    if (limiter === undefined) {
      const storeClient = getRedisClient()
      limiter = storeClient
        ? new RateLimiterRedis({
            storeClient,
            points: opts.points,
            duration: opts.duration,
            keyPrefix: opts.keyPrefix,
            execEvenly: false
          })
        : null
    }
    if (!limiter) {
      return c.json({ error: 'Rate limiter unavailable; retry shortly' }, 503)
    }
    const outcome = await consumeWithin(limiter, userId)
    if (outcome.kind === 'unavailable') {
      return c.json({ error: 'Rate limiter unavailable; retry shortly' }, 503)
    }
    if (outcome.kind === 'limited') {
      const retryAfter = Math.ceil(outcome.res.msBeforeNext / 1000) || opts.duration
      c.header('Retry-After', retryAfter.toString())
      return c.json({ error: 'Too many admin requests; try again later' }, 429)
    }
    return next()
  }
}

export async function adminAuthMiddleware(c: Context, next: Next) {
  // Reject browser requests from public app origins (e.g. https://docs.plus) in production.
  if (config.app.env === 'production') {
    const origin = c.req.header('Origin')
    if (origin && !config.security.adminOriginAllowlist.includes(origin)) {
      return c.json({ error: 'Origin not allowed for admin routes' }, 403)
    }
  }

  const authHeader = c.req.header('Authorization')

  if (!authHeader?.startsWith('Bearer ')) {
    return c.json({ error: 'Authorization header required' }, 401)
  }

  const token = authHeader.slice(7)

  // Reject expired JWTs immediately before calling Supabase Auth.
  if (isJwtExpired(token)) {
    return c.json({ error: 'Invalid or expired token' }, 401)
  }

  // Bypass the 60s positive token cache so revoked or banned admins lose access immediately.
  const outcome = await verifySupabaseTokenOutcome(token, { bypassCache: true })
  if (outcome.kind === 'unavailable') {
    return c.json({ error: 'Auth service temporarily unavailable' }, 503)
  }
  if (outcome.kind === 'invalid') {
    return c.json({ error: 'Invalid or expired token' }, 401)
  }
  if (outcome.kind !== 'user') {
    const _exhaustive: never = outcome
    return _exhaustive
  }

  // A connected app must never get admin power.
  if (isConnectedAppToken(token)) {
    return c.json({ error: 'Connected apps cannot use admin routes' }, 403)
  }

  const user = outcome.user
  const supabase = getSupabaseClient()

  if (!supabase) {
    adminLogger.error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not configured')
    return c.json({ error: 'Server configuration error' }, 500)
  }

  try {
    const { data: adminData, error } = await supabase
      .from('admin_users')
      .select('user_id')
      .eq('user_id', user.sub)
      .maybeSingle()

    if (error) {
      adminLogger.error({ err: error }, 'Failed to check admin status')
      return c.json({ error: 'Failed to verify admin status' }, 500)
    }

    if (!adminData) {
      return c.json({ error: 'Admin access required' }, 403)
    }

    c.set('user', user)
    c.set('userId', user.sub)

    // Per-admin rate limit (separate from public IP global limiter).
    const isMutation = c.req.method !== 'GET' && c.req.method !== 'HEAD'
    const limiters = getAdminLimiters()
    const activeLimiter = isMutation ? limiters.mutationLimiter : limiters.readLimiter
    if (activeLimiter) {
      const limitOutcome = await consumeWithin(activeLimiter, user.sub)
      if (limitOutcome.kind === 'limited') {
        const retryAfter =
          Math.ceil(limitOutcome.res.msBeforeNext / 1000) ||
          (isMutation ? ADMIN_MUTATION_LIMIT_DURATION_S : ADMIN_READ_LIMIT_DURATION_S)
        c.header('Retry-After', retryAfter.toString())
        return c.json({ error: 'Too many admin requests; try again later' }, 429)
      }
      if (limitOutcome.kind === 'unavailable' && isMutation && config.app.env === 'production') {
        return c.json({ error: 'Rate limiter unavailable; retry shortly' }, 503)
      }
    }

    await next()

    // Structured audit trail shipped to Loki by Alloy (covers both adminRouter and emailSetupModule).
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
