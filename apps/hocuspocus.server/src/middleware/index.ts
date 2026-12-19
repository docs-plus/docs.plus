import '../types' // For type augmentation

import { type Context, Hono, type Next } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'

import { HYPERMULTIMEDIA_MOUNT_PATH } from '../api/routers/hypermultimedia.router'
import { config } from '../config/env'
import { clientAddress } from '../lib/clientAddress'
import { httpLogger } from '../lib/logger'
import { createRateLimitPolicy, type RateLimitPolicy } from '../lib/rateLimitPolicy'
import { getRedisClient } from '../lib/redis'
import { isMarkdownReadPath } from '../modules/document-conversion'
import {
  LINK_ARCHIVE_PATH,
  LINK_ICON_PATH,
  LINK_IMAGE_PATH,
  LINK_METADATA_MOUNT_PATH
} from '../modules/link-metadata'
import { isSocialCardPath } from '../modules/social-card'
import { WEB_VITALS_MOUNT_PATH } from '../modules/web-vitals'
import type { RedisClient } from '../types/redis.types'

const redisClient = getRedisClient()

// Per-user duplicate budget (#820): bounds S3 copy amplification (32 objects x 10 MiB)
// once any non-anonymous signed-in user can duplicate public or Open documents.
export const DUPLICATE_RATE_LIMIT_POINTS = 10
export const DUPLICATE_RATE_LIMIT_DURATION_S = 15 * 60

// Per-user custom link name budgets (#619): 60 availability checks/min and 10 renames/hr.
export const SLUG_CHECK_RATE_LIMIT_POINTS = 60
export const SLUG_CHECK_RATE_LIMIT_DURATION_S = 60
export const SLUG_RENAME_RATE_LIMIT_POINTS = 10
export const SLUG_RENAME_RATE_LIMIT_DURATION_S = 60 * 60

// Dedicated IP budget for public Markdown reads (#822), separate from the global
// pool so coding-agent traffic cannot exhaust a shared office NAT's pad budget.
export const MARKDOWN_READ_RATE_LIMIT_POINTS = 60
export const MARKDOWN_READ_RATE_LIMIT_DURATION_S = 60

// Per-IP budget for public MX checks (#856): bounds DNS amplification on POST /api/email/validate.
export const EMAIL_VALIDATE_RATE_LIMIT_POINTS = 10
export const EMAIL_VALIDATE_RATE_LIMIT_DURATION_S = 60

// Dedicated IP buckets for provider webhooks and unsubscribe pages (#859) so bursty
// Svix retries or corporate mail scanners never collide with pad traffic on the global pool.
export const EMAIL_WEBHOOK_RATE_LIMIT_POINTS = 120
export const EMAIL_WEBHOOK_RATE_LIMIT_DURATION_S = 60
export const EMAIL_UNSUBSCRIBE_RATE_LIMIT_POINTS = 30
export const EMAIL_UNSUBSCRIBE_RATE_LIMIT_DURATION_S = 60

const EMAIL_WEBHOOKS_PATH_PREFIX = '/api/email/webhooks/'
const EMAIL_UNSUBSCRIBE_PATH = '/api/email/unsubscribe'

// Media reads get their own budget rather than an exemption. The route is public
// and every GET is an S3 round trip, so an unbounded one is an amplifier.
// Production runs RATE_LIMIT_MAX=500, so the 25 cold pad loads derived at the
// construction site below become 250 — a browsing session, not a single visit.
export const MEDIA_READ_BUDGET_FACTOR = 10

// Owned by the router, so renaming the mount cannot silently move media reads back
// onto the global budget. The trailing slash is load-bearing: without it a path
// such as `/api/plugins/hypermultimedia-other` would claim the media budget too.
const MEDIA_READ_PATH_PREFIX = `${HYPERMULTIMEDIA_MOUNT_PATH}/`

// One cold pad spends one point per distinct link origin, so a link-heavy page
// would eat the global budget in a few loads.
const LINK_ICON_BUDGET_FACTOR = 10

// The metadata, image and archive routes share this bucket, so a hovercard spends up to
// two points per link, and a click on "View archived copy" one more. On the global bucket
// a 429 there would also break pad and chat REST calls from the same address.
const LINK_METADATA_BUDGET_FACTOR = 10

// Crawlers fetch the card from their own addresses, and one shared link brings several.
const SOCIAL_CARD_BUDGET_FACTOR = 4

type EdgeRateLimitBucket =
  | 'metadata-icon'
  | 'link-metadata'
  | 'social-card'
  | 'doc-markdown'
  | 'email-webhook'
  | 'email-unsubscribe'
  | 'media-read'

interface EdgeRoutePolicy {
  match: (method: string, path: string) => boolean
  log: boolean
  rateLimit: 'bypass' | EdgeRateLimitBucket
}

const DEFAULT_EDGE_POLICY = { log: true, rateLimit: 'global' as const }

// First match wins; one table governs both logging opt-outs (`pinoLogger`) and IP buckets.
const EDGE_ROUTE_POLICIES: readonly EdgeRoutePolicy[] = [
  // Web Vitals beacons must never log client IP, user-agent, or beacon metadata,
  // and use their own 204-drop IP limiter rather than the global pad pool.
  {
    match: (method, path) => method === 'POST' && path === WEB_VITALS_MOUNT_PATH,
    log: false,
    rateLimit: 'bypass'
  },
  // Preflight CORS requests bypass rate limiting.
  {
    match: (method) => method === 'OPTIONS',
    log: true,
    rateLimit: 'bypass'
  },
  // Health check probes (Traefik, k8s) bypass rate limiting.
  {
    match: (_method, path) => path === '/health' || path.startsWith('/health/'),
    log: true,
    rateLimit: 'bypass'
  },
  // Admin routes run their own per-admin rate limiter after auth so dashboard
  // traffic never exhausts or collides with the operator's public IP pad bucket.
  {
    match: (_method, path) => path === '/api/admin' || path.startsWith('/api/admin/'),
    log: true,
    rateLimit: 'bypass'
  },
  // No method check: Hono runs a HEAD through the GET route, so HEAD spends this budget too.
  {
    match: (_method, path) => path === LINK_ICON_PATH,
    log: true,
    rateLimit: 'metadata-icon'
  },
  {
    match: (_method, path) =>
      path === LINK_METADATA_MOUNT_PATH || path === LINK_IMAGE_PATH || path === LINK_ARCHIVE_PATH,
    log: true,
    rateLimit: 'link-metadata'
  },
  {
    match: (_method, path) => isSocialCardPath(path),
    log: true,
    rateLimit: 'social-card'
  },
  {
    match: (_method, path) => isMarkdownReadPath(path),
    log: true,
    rateLimit: 'doc-markdown'
  },
  {
    match: (_method, path) => path.startsWith(EMAIL_WEBHOOKS_PATH_PREFIX),
    log: true,
    rateLimit: 'email-webhook'
  },
  {
    match: (_method, path) => path === EMAIL_UNSUBSCRIBE_PATH,
    log: true,
    rateLimit: 'email-unsubscribe'
  },
  // Public read only. POST on this prefix is an upload and stays on the global budget.
  {
    match: (method, path) => method === 'GET' && path.startsWith(MEDIA_READ_PATH_PREFIX),
    log: true,
    rateLimit: 'media-read'
  }
]

const resolveEdgeRoutePolicy = (method: string, path: string) => {
  for (const policy of EDGE_ROUTE_POLICIES) {
    if (policy.match(method, path)) return policy
  }
  return DEFAULT_EDGE_POLICY
}

export const setRateLimitHeaders = (
  c: Context,
  {
    limit,
    remaining,
    resetMs,
    retryAfter
  }: { limit: number; remaining: number; resetMs: number; retryAfter?: number }
) => {
  c.header('X-RateLimit-Limit', limit.toString())
  c.header('X-RateLimit-Remaining', remaining.toString())
  c.header('X-RateLimit-Reset', new Date(Date.now() + resetMs).toISOString())
  if (retryAfter !== undefined) {
    c.header('Retry-After', retryAfter.toString())
  }
}

const applyRateLimit = async (
  c: Context,
  next: Next,
  policy: RateLimitPolicy,
  key: string,
  points: number
) => {
  // The key holds nothing the caller writes. Keying it on User-Agent too gave a
  // client that increments that header a fresh budget on every request. That
  // keying also minted one Redis key per distinct value, in the same volatile
  // keyspace the claim-check payloads live in.
  const decision = await policy.consume(key)

  if (decision.kind === 'limited') {
    setRateLimitHeaders(c, {
      limit: points,
      remaining: 0,
      resetMs: decision.msBeforeNext,
      retryAfter: decision.retryAfter
    })

    // House envelope. The retry seconds live in `Retry-After` only: `error.details`
    // is stripped outside development, so a body field would vanish in production.
    return c.json(
      {
        success: false,
        error: {
          message: 'Too many requests, please try again later',
          code: 'RATE_LIMIT_EXCEEDED'
        }
      },
      429
    )
  }

  if (decision.kind === 'allowed' && !decision.degraded) {
    setRateLimitHeaders(c, {
      limit: points,
      remaining: decision.remainingPoints,
      resetMs: decision.msBeforeNext
    })
  }

  return next()
}

interface RateLimiterOptions {
  points: number
  duration: number // seconds
  keyPrefix?: string
  storeClient?: RedisClient | null
}

const createHttpRateLimiter = (
  options: RateLimiterOptions & { keyPrefix: string },
  keyOf: (c: Context) => string | null | undefined
) => {
  const { points, duration, keyPrefix } = options
  const storeClient = options.storeClient === undefined ? redisClient : options.storeClient

  if (!storeClient) {
    httpLogger.warn({ keyPrefix }, 'Redis not available, rate limiting disabled')
  }

  const policy = createRateLimitPolicy({
    points,
    duration,
    keyPrefix,
    redis: storeClient,
    onUnavailable: 'fail-open',
    logger: httpLogger
  })

  const middleware = async (c: Context, next: Next) => {
    if (!storeClient) return next()
    const key = keyOf(c)
    if (!key) return next()
    return applyRateLimit(c, next, policy, key, points)
  }

  return { policy, middleware }
}

export const rateLimiter = (options: RateLimiterOptions) => {
  const keyPrefix = options.keyPrefix ?? 'rl'
  const { policy, middleware } = createHttpRateLimiter({ ...options, keyPrefix }, clientAddress)

  // Reads the bucket without spending it. A slow or failing Redis reads as budget
  // left, the same fail-open answer the consume above gives, and counts the same way.
  const hasBudget = async (c: Context): Promise<boolean> => {
    const ip = clientAddress(c)
    if (ip === null) return true
    return policy.hasBudget(ip)
  }

  return Object.assign(middleware, { hasBudget })
}

/** Per-user Redis rate limiter; runs after `requireUser` so `c.get('userId')` is verified. */
export const userRateLimiter = (options: RateLimiterOptions) =>
  createHttpRateLimiter(
    { ...options, keyPrefix: options.keyPrefix ?? 'rl-user' },
    (c) => c.get('userId') as string | undefined
  ).middleware

export const createDuplicateRateLimiter = (storeClient?: RedisClient | null) =>
  userRateLimiter({
    points: DUPLICATE_RATE_LIMIT_POINTS,
    duration: DUPLICATE_RATE_LIMIT_DURATION_S,
    keyPrefix: 'doc-duplicate',
    storeClient
  })

export const createSlugCheckRateLimiter = (storeClient?: RedisClient | null) =>
  userRateLimiter({
    points: SLUG_CHECK_RATE_LIMIT_POINTS,
    duration: SLUG_CHECK_RATE_LIMIT_DURATION_S,
    keyPrefix: 'doc-slug-check',
    storeClient
  })

export const createSlugRenameRateLimiter = (storeClient?: RedisClient | null) =>
  userRateLimiter({
    points: SLUG_RENAME_RATE_LIMIT_POINTS,
    duration: SLUG_RENAME_RATE_LIMIT_DURATION_S,
    keyPrefix: 'doc-slug-rename',
    storeClient
  })

export const createEmailValidateRateLimiter = (storeClient?: RedisClient | null) =>
  rateLimiter({
    points: EMAIL_VALIDATE_RATE_LIMIT_POINTS,
    duration: EMAIL_VALIDATE_RATE_LIMIT_DURATION_S,
    keyPrefix: 'email-validate',
    storeClient
  })

export const emailValidateRateLimiter = createEmailValidateRateLimiter()

export const pinoLogger = () => {
  return async (c: Context, next: Next) => {
    const path = c.req.path
    const method = c.req.method
    if (!resolveEdgeRoutePolicy(method, path).log) {
      return next()
    }

    const start = Date.now()
    const requestId = c.get('requestId')
    const userAgent = c.req.header('user-agent')
    const ip = clientAddress(c) ?? 'unknown'

    httpLogger.info({
      msg: 'Incoming request',
      requestId,
      method,
      path,
      ip,
      userAgent
    })

    try {
      await next()
    } catch (err) {
      httpLogger.error({
        msg: 'Request error',
        requestId,
        method,
        path,
        err
      })
      throw err
    }

    const duration = Date.now() - start
    const status = c.res.status

    let logLevel: 'error' | 'warn' | 'info' = 'info'
    if (status >= 500) {
      logLevel = 'error'
    } else if (status >= 400) {
      logLevel = 'warn'
    }

    httpLogger[logLevel]({
      msg: 'Request completed',
      requestId,
      method,
      path,
      status,
      duration: `${duration}ms`,
      ip
    })
  }
}

export type McpRateLimitDecision =
  | { kind: 'verified' }
  | { kind: 'limited'; response: Response }
  | { kind: 'auth-unavailable' }
  | { kind: 'fallthrough' }

export interface MiddlewareOptions {
  /**
   * Evaluates `/api/mcp` transport calls: verified OAuth callers spend `mcp-req` once
   * and skip the global limiter; Auth 503s charge `mcp-auth-503`.
   */
  mcpRateLimit: (
    c: Context,
    hasBudget: () => Promise<boolean>,
    path?: string
  ) => Promise<McpRateLimitDecision>
  /** Optional Redis client override for tests; defaults to the shared Redis client. */
  storeClient?: RedisClient | null
}

export const setupMiddleware = (app: Hono, opts: MiddlewareOptions) => {
  // First so preflight OPTIONS gets CORS headers.
  // Development allows any origin. Production restricts to the resolved allowlist;
  // never pair a wildcard origin with credentials.
  const isDevelopment = process.env.NODE_ENV === 'development'
  const prodOrigins = config.security.originAllowlist

  app.use(
    '*',
    cors({
      origin: isDevelopment ? (origin) => origin || '*' : prodOrigins,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      // Mcp-Protocol-Version serves browser MCP clients, such as the inspector.
      // Server-side hosts send no Origin, so CORS never reaches them.
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'token',
        'X-Requested-With',
        'Mcp-Protocol-Version',
        'MCP-Method',
        'MCP-Name',
        'Mcp-Session-Id',
        'Last-Event-ID'
      ],
      // Content-Disposition carries the export filename. Without it here the browser
      // hides the header cross-origin and every download lands under a guessed name.
      // WWW-Authenticate is how a browser MCP client finds the OAuth metadata.
      exposeHeaders: [
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
        'Content-Disposition',
        'WWW-Authenticate',
        'Retry-After'
      ],
      maxAge: 86400
    })
  )

  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:']
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: false
    })
  )

  app.use('*', pinoLogger())

  // Build every limiter ONCE (not per request) so RateLimiterRedis instances are reused.
  const globalRateLimiter = rateLimiter({
    points: config.security.rateLimitMax,
    duration: 15 * 60,
    keyPrefix: 'global',
    storeClient: opts.storeClient
  })

  // One pad load fetches every picture through the media proxy, so a document
  // holding 20 images spent 20 points of the global budget on a cold open. That
  // let about 25 page views exhaust an address, and an office NAT is one address.
  const bucketLimiters: Record<EdgeRateLimitBucket, ReturnType<typeof rateLimiter>> = {
    'media-read': rateLimiter({
      points: config.security.rateLimitMax * MEDIA_READ_BUDGET_FACTOR,
      duration: 15 * 60,
      keyPrefix: 'media-read',
      storeClient: opts.storeClient
    }),
    'metadata-icon': rateLimiter({
      points: config.security.rateLimitMax * LINK_ICON_BUDGET_FACTOR,
      duration: 15 * 60,
      keyPrefix: 'metadata-icon',
      storeClient: opts.storeClient
    }),
    'link-metadata': rateLimiter({
      points: config.security.rateLimitMax * LINK_METADATA_BUDGET_FACTOR,
      duration: 15 * 60,
      keyPrefix: 'link-metadata',
      storeClient: opts.storeClient
    }),
    'social-card': rateLimiter({
      points: config.security.rateLimitMax * SOCIAL_CARD_BUDGET_FACTOR,
      duration: 15 * 60,
      keyPrefix: 'social-card',
      storeClient: opts.storeClient
    }),
    'doc-markdown': rateLimiter({
      points: MARKDOWN_READ_RATE_LIMIT_POINTS,
      duration: MARKDOWN_READ_RATE_LIMIT_DURATION_S,
      keyPrefix: 'doc-markdown',
      storeClient: opts.storeClient
    }),
    'email-webhook': rateLimiter({
      points: EMAIL_WEBHOOK_RATE_LIMIT_POINTS,
      duration: EMAIL_WEBHOOK_RATE_LIMIT_DURATION_S,
      keyPrefix: 'email-webhook',
      storeClient: opts.storeClient
    }),
    'email-unsubscribe': rateLimiter({
      points: EMAIL_UNSUBSCRIBE_RATE_LIMIT_POINTS,
      duration: EMAIL_UNSUBSCRIBE_RATE_LIMIT_DURATION_S,
      keyPrefix: 'email-unsubscribe',
      storeClient: opts.storeClient
    })
  }

  const mcpAuth503RateLimiter = rateLimiter({
    points: 100,
    duration: 60,
    keyPrefix: 'mcp-auth-503',
    storeClient: opts.storeClient
  })

  app.use('*', async (c, next) => {
    const path = c.req.path
    const policy = resolveEdgeRoutePolicy(c.req.method, path)

    if (policy.rateLimit === 'bypass') {
      return next()
    }
    if (policy.rateLimit !== 'global') {
      return bucketLimiters[policy.rateLimit](c, next)
    }

    // Verified MCP calls skip the global limiter while the address has budget left (#551, #811).
    // Auth outages charge `mcp-auth-503` (100/60 s per IP) instead of the global 15-min bucket.
    const mcpDecision = await opts.mcpRateLimit(c, () => globalRateLimiter.hasBudget(c), path)
    if (mcpDecision.kind === 'limited') {
      return mcpDecision.response
    }
    if (mcpDecision.kind === 'verified') {
      return next()
    }
    if (mcpDecision.kind === 'auth-unavailable') {
      return mcpAuth503RateLimiter(c, next)
    }

    return globalRateLimiter(c, next)
  })
}
