import './lib/instrument'

import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { requestId } from 'hono/request-id'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'

import pkg from '../package.json'
import emailRouter from './api/email'
import { adminAuthMiddleware } from './api/middleware/adminAuth'
import { optionalPadReader, requireUser } from './api/middleware/auth'
import adminRouter from './api/routers/admin.router'
import documentsRouter from './api/routers/documents.router'
import healthRouter from './api/routers/health.router'
import hypermultimediaRouter, {
  HYPERMULTIMEDIA_MOUNT_PATH
} from './api/routers/hypermultimedia.router'
import { config } from './config/env' // import runs env validation (fail-fast at boot)
import { houseEnvelopeHook } from './http/envelope'
import { verifyServiceRole, verifySupabaseTokenOutcome } from './lib/auth'
import { deliverEmail, recordEmailBounce } from './lib/email/delivery'
import { getEmailDlqDepth } from './lib/email/dlq'
import { getEmailProvider } from './lib/email/providers'
import { resendTagValue } from './lib/email/providers/resend'
import { closeEmailQueue, getEmailQueueHealth } from './lib/email/queue'
import { AppError, getErrorResponse } from './lib/errors'
import { createInFlightRoutes } from './lib/inFlightRoutes'
import { captureHttpError, captureUnknown, flushObservability } from './lib/instrument'
import { conversionLogger, logger, restApiLogger } from './lib/logger'
import { mediaCookieHeader } from './lib/mediaSession'
import {
  httpMetricsMiddleware,
  metricsContentType,
  metricsText,
  PUSH_PROMPT_OUTCOMES,
  PUSH_PROMPT_PLATFORMS,
  pushPromptOutcomesTotal,
  seedRestAlertSeries
} from './lib/metrics'
import { setPadCardForgetter } from './lib/padLinkCards'
import { prisma, shutdownDatabase } from './lib/prisma'
import { getOwnerProfiles } from './lib/profiles'
import { disconnectRedis, getRedisClient } from './lib/redis'
import { padSlugOfUrl } from './lib/slug'
import { getServiceRoleClient } from './lib/supabase'
import { TIMED_OUT, withinTimeout } from './lib/withinTimeout'
import { setupMiddleware, userRateLimiter } from './middleware'
import * as documentChanges from './modules/document-changes'
import { createComputeDocumentChanges } from './modules/document-changes/domain/computeDocumentChanges'
import * as documentContent from './modules/document-content'
import * as documentConversion from './modules/document-conversion'
import * as documentSharing from './modules/document-sharing'
import * as documentVersions from './modules/document-versions'
import * as emailSetup from './modules/email-setup'
import * as emailWebhooks from './modules/email-webhooks'
import * as linkMetadata from './modules/link-metadata'
import * as mcp from './modules/mcp'
import * as openapi from './modules/openapi'
import * as socialCard from './modules/social-card'
import * as webVitals from './modules/web-vitals'

const app = new Hono()

// Correlation id first so every log line and error capture can carry it.
app.use('*', requestId())

// Record latency + count per matched route on the shared Prometheus registry.
// Outermost so it also sees responses the rate limiter short-circuits (429s).
app.use('*', httpMetricsMiddleware())

// Track active matched route patterns so drain timeouts reveal hung handlers.
const inFlight = createInFlightRoutes()
app.use('*', inFlight.middleware)

// OpenAPI 3.1 spec + Swagger UI. Built eagerly so a malformed document fails at
// boot, not on first request. A relative server URL keeps Try-it-out on
// whichever origin served the page.
const openapiModule = openapi.init({
  servers: [{ url: '/', description: 'This server' }],
  version: pkg.version
})
// Swagger UI loads from a CDN, so its page needs a widened CSP. Registered
// above setupMiddleware because secureHeaders rewrites the header after next().
app.use(openapi.DOCS_PATH, openapi.swaggerUiCsp)

// Built before the middleware, whose rate-limit skip shares this module's bearer check.
// Its own content client, so hop and decode logs carry the `mcp` module, while
// sharing one room-registry reader and DNS cache with `documentContent`.
const redisClient = getRedisClient()
const sharedRoomRegistry = redisClient
  ? documentContent.createRoomRegistryReader({
      redis: redisClient,
      baseUrl: config.hocuspocus.internalUrl,
      allowedPeerUrls: config.hocuspocus.internalPeers,
      logger: logger.child({ module: 'room-registry' })
    })
  : undefined

const mcpLogger = logger.child({ module: 'mcp' })
const mcpComputeChanges = createComputeDocumentChanges({
  prisma,
  logger: mcpLogger,
  getOwnerProfiles,
  fallbackOnPrunedBaseline: true
})
const mcpModule = mcp.init({
  prisma,
  logger: mcpLogger,
  content: documentContent.createContentClient({
    baseUrl: config.hocuspocus.internalUrl,
    serviceRoleKey: config.supabase.serviceRoleKey ?? null,
    prisma,
    logger: mcpLogger,
    redis: redisClient,
    allowedPeerUrls: config.hocuspocus.internalPeers,
    roomRegistry: sharedRoomRegistry
  }),
  verifyToken: verifySupabaseTokenOutcome,
  publicBaseUrl: config.app.publicUrl,
  appUrl: config.email.appUrl,
  authIssuer: config.mcp.authIssuer,
  allowedOrigins: config.security.originAllowlist,
  redis: redisClient,
  supabase: getServiceRoleClient(),
  supabaseUrl: config.supabase.url,
  supabaseAnonKey: config.supabase.anonKey,
  computeChanges: mcpComputeChanges,
  retentionDays: config.worker.autosaveRetentionDays,
  version: pkg.version
})
setupMiddleware(app, { mcpRateLimit: mcpModule.mcpRateLimit })

app.use('*', async (c, next) => {
  c.set('prisma', prisma)
  c.set('redis', getRedisClient())
  await next()
})

app.get('/', (c) => {
  return c.json({ message: 'Hello World!' })
})

// Prometheus exposition — internal only: bound to port 4000 and Traefik routes
// just /api and /health, so this is unreachable from the public edge.
app.get('/metrics', async (c) => {
  c.header('Content-Type', metricsContentType)
  return c.body(await metricsText())
})

// Aggregate push permission prompt outcomes from the local webapp (#866).
// Count-only strict enums; never logs user IDs, document IDs, or PII.
const pushOutcomeBodySchema = z.object({
  outcome: z.enum(PUSH_PROMPT_OUTCOMES),
  platform: z.enum(PUSH_PROMPT_PLATFORMS)
})
const pushOutcomeRateLimiter = userRateLimiter({
  points: 30,
  duration: 60 * 60,
  keyPrefix: 'push-outcome'
})
app.post(
  '/api/metrics/push-outcome',
  requireUser,
  pushOutcomeRateLimiter,
  zValidator('json', pushOutcomeBodySchema, houseEnvelopeHook),
  (c) => {
    const { outcome, platform } = c.req.valid('json')
    pushPromptOutcomesTotal.inc({ outcome, platform })
    return c.body(null, 204)
  }
)

const webVitalsModule = webVitals.init({
  allowedOrigins: config.security.originAllowlist,
  redis: redisClient,
  logger: logger.child({ module: 'web-vitals' })
})
app.route(webVitals.WEB_VITALS_MOUNT_PATH, webVitalsModule.router)

app.route('/health', healthRouter)
app.route('/api/documents', documentsRouter)
// Mounted after the legacy documents router. Content routes are two-segment, so
// they cannot be shadowed by its single-segment `/:docName` read.
const documentContentModule = documentContent.init({
  prisma,
  logger: logger.child({ module: 'document-content' }),
  verifyServiceRole,
  serviceRoleKey: config.supabase.serviceRoleKey ?? null,
  wsApplyBaseUrl: config.hocuspocus.internalUrl,
  redis: redisClient,
  allowedPeerUrls: config.hocuspocus.internalPeers,
  roomRegistry: sharedRoomRegistry
})
app.route('/api/documents', documentContentModule.router)
// Reads are served straight from Prisma here; checkpoints and restores are
// forwarded to the collaboration process, which owns the live Y.Doc.
const documentVersionsModule = documentVersions.init({
  prisma,
  logger: logger.child({ module: 'document-versions' }),
  verifyServiceRole,
  serviceRoleKey: config.supabase.serviceRoleKey ?? null,
  wsOpsBaseUrl: config.hocuspocus.internalUrl,
  getOwnerProfiles
})
app.route('/api/documents', documentVersionsModule.router)
const documentChangesModule = documentChanges.init({
  prisma,
  logger: logger.child({ module: 'document-changes' }),
  verifyServiceRole,
  getOwnerProfiles
})
app.route('/api/documents', documentChangesModule.router)
const documentConversionModule = documentConversion.init({
  prisma,
  logger: conversionLogger,
  // `PUBLIC_RESTAPI_URL`, never a request header: this is persisted into document
  // content, and `X-Forwarded-Host` is client-settable. Unset drops imported
  // images with a warning rather than storing an origin nobody can resolve.
  mediaPublicBaseUrl: config.app.publicUrl,
  mediaCookieFor: (uid) => mediaCookieHeader(uid, config.storage.mediaCookieSecret)
})
app.route('/api/documents', documentConversionModule.router)
const documentSharingModule = documentSharing.init({
  prisma,
  logger: logger.child({ module: 'document-sharing' }),
  redis: redisClient,
  inviteLinkSecret: config.security.inviteLinkSecret,
  appUrl: config.email.appUrl
})
app.route('/api/documents', documentSharingModule.router)
if (!config.security.inviteLinkSecret) {
  restApiLogger.warn(
    'INVITE_LINK_SECRET is not set: invite link and email invite routes fail closed with 503'
  )
}
// The card PNG and the pad hovercard. Both paths have two segments, so the legacy
// `/:docName` read never shadows them.
const socialCardModule = socialCard.init({
  prisma,
  logger: logger.child({ module: 'social-card' }),
  kinds: config.socialCard.kinds,
  fallbackImageUrl: config.socialCard.fallbackImageUrl,
  publicUrl: config.app.publicUrl,
  optionalPadReader
})
app.route(socialCard.SOCIAL_CARD_MOUNT_PATH, socialCardModule.router)
app.route(HYPERMULTIMEDIA_MOUNT_PATH, hypermultimediaRouter)
if (!config.storage.mediaCookieSecret) {
  restApiLogger.warn('MEDIA_COOKIE_SECRET is not set: Private document media loads for nobody')
}
app.route('/api/email', emailRouter)
// Optional: with no valid secret the route stays unmounted and answers 404.
// An invalid secret never holds product mail; it only logs why.
const { delivery, webhookSecret, facts } = config.email
if (webhookSecret) {
  const emailWebhooksModule = emailWebhooks.init({
    webhookSecret,
    namespaceTag: delivery.status === 'ready' ? resendTagValue(delivery.keyNamespace) : null,
    redis: getRedisClient(),
    recordEmailBounce,
    logger: logger.child({ module: 'email-webhooks' })
  })
  app.route('/api/email/webhooks', emailWebhooksModule.router)
} else if (facts.webhookSecretState === 'invalid') {
  restApiLogger.error(
    { variable: 'RESEND_WEBHOOK_SECRET', rule: 'base64 of at least 24 bytes' },
    'email webhook secret invalid'
  )
}
// Ahead of the admin router: the module carries the same admin guard, and its
// handler answers first, so `is_admin` runs once per request.
const emailSetupModule = emailSetup.init({
  delivery,
  facts,
  adminAuth: adminAuthMiddleware,
  getEmailProvider,
  deliverEmail,
  getEmailQueueHealth,
  getEmailDlqDepth,
  supabase: getServiceRoleClient(),
  redis: getRedisClient(),
  logger: logger.child({ module: 'email-setup' })
})
app.route('/api/admin/email/setup', emailSetupModule.router)
app.route('/api/admin', adminRouter)
const linkMetadataModule = linkMetadata.init({
  redis: getRedisClient(),
  logger: logger.child({ module: 'link-metadata' }),
  iconMaxBytes: config.linkMetadata.iconMaxBytes,
  publicUrl: config.app.publicUrl,
  ownImage: socialCardModule.ownImage,
  apiKeys: config.linkMetadata.apiKeys,
  padSlugOf: (url) => padSlugOfUrl(url, config.app.hosts)
})
app.route(linkMetadata.LINK_METADATA_MOUNT_PATH, linkMetadataModule.router)
// A pad turned Private, trashed or erased drops its cached link cards.
setPadCardForgetter(linkMetadataModule.forgetPad)
app.route(mcp.MCP_MOUNT_PATH, mcpModule.router)
// RFC 9728's standard locations, beside the /api/mcp copy the 401 header names (#550).
app.route(mcp.RESOURCE_METADATA_PATH, mcpModule.wellKnownRouter)
app.route('/api/connected-apps', mcpModule.connectedAppsRouter)
// Absolute paths (/openapi.json, /docs), so this mounts at the root.
app.route('/', openapiModule.router)

// Single error contract: map AppError → status, redact unknown errors, one envelope.
app.notFound((c) =>
  c.json({ success: false, error: { message: 'Not found', code: 'NOT_FOUND' } }, 404)
)
app.onError((err, c) => {
  const context = { requestId: c.get('requestId'), method: c.req.method, path: c.req.path }
  restApiLogger.error({ err, ...context }, 'Unhandled request error')
  const userId = c.get('userId') ?? c.get('user')?.sub
  captureHttpError(err, { extra: context, ...(userId ? { user: { id: userId } } : {}) })
  const status = (err instanceof AppError ? err.statusCode : 500) as ContentfulStatusCode
  return c.json(getErrorResponse(err instanceof Error ? err : new Error(String(err))), status)
})

seedRestAlertSeries()

// Bun's 10 s default closed the socket mid-duplicate while the handler ran on. A
// slow copy then reported failure over a copy that completed, and a retry stacked
// a second one. The 60 s budget covers the bounded media copy a duplicate does —
// the objects its snapshot names, sequentially, inside the request.
const server = Bun.serve({
  fetch: app.fetch,
  port: config.app.port,
  hostname: '0.0.0.0',
  idleTimeout: 60
})

restApiLogger.info({
  msg: '🚀 REST API Server started successfully',
  port: server.port,
  environment: config.app.env,
  url: `http://localhost:${server.port}`,
  config: {
    hocuspocus_logger: config.hocuspocus.logger.enabled,
    hocuspocus_throttle: config.hocuspocus.throttle.enabled,
    database: config.database.url ? 'configured' : 'not set',
    redis: getRedisClient() ? 'connected' : 'disabled'
  }
})

// Bounds rolling-deploy drain before DB close and Sentry flush inside the 30 s
// stop_grace_period. On timeout, `inFlightRoutes` separates active handlers
// from idle Traefik keep-alive sockets (`pendingRequests` > 0 with empty map).
const DRAIN_TIMEOUT_MS = 10_000

let shuttingDown = false
let shutdownExitCode = 0

// exitCode is 1 on a crash. A crash that drained cleanly still exited 0, so
// `concurrently --kill-others-on-fail` never fired and the rest of the dev stack
// stayed up against a dead REST. Docker's restart policy reads the same code.
const shutdown = async (exitCode = 0) => {
  if (shuttingDown) {
    shutdownExitCode = Math.max(shutdownExitCode, exitCode)
    return
  }
  shuttingDown = true
  shutdownExitCode = Math.max(shutdownExitCode, exitCode)
  restApiLogger.info('Shutting down REST API gracefully...')

  try {
    // Stop accepting new requests, then wait for the in-flight ones. A bare
    // stop() drops that promise. An export or import was therefore cut on every
    // rolling deploy — work that holds no pooled Prisma client to delay the tail.
    const drainOutcome = await withinTimeout(server.stop(), DRAIN_TIMEOUT_MS)
    // Without this line a long retire looks the same as a clean one in Loki (#760).
    if (drainOutcome === TIMED_OUT) {
      restApiLogger.warn(
        {
          timeoutMs: DRAIN_TIMEOUT_MS,
          pendingRequests: server.pendingRequests,
          pendingWebSockets: server.pendingWebSockets,
          inFlightRoutes: inFlight.snapshot()
        },
        'REST server did not drain in time — continuing shutdown'
      )
    }

    // Close MCP after in-flight HTTP requests drain so active MCP tool calls finish
    // cleanly during rolling deploys instead of failing mid-request.
    await mcpModule.close()
    await closeEmailQueue()
    await shutdownDatabase()
    await disconnectRedis()

    restApiLogger.info('✅ REST API shutdown complete')
    await flushObservability()
    process.exit(shutdownExitCode)
  } catch (err) {
    restApiLogger.error({ err }, '❌ Error during shutdown')
    captureUnknown(err)
    await flushObservability()
    process.exit(1)
  }
}

// Wrapped: a bare handler receives the signal name, which would land in exitCode.
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

process.on('unhandledRejection', (reason) => {
  restApiLogger.error({ err: reason }, 'Unhandled promise rejection')
  captureUnknown(reason)
})
process.on('uncaughtException', (err) => {
  restApiLogger.error({ err }, 'Uncaught exception — shutting down')
  captureUnknown(err)
  void shutdown(1)
})
