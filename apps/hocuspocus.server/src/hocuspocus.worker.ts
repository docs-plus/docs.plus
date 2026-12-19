import './lib/instrument'

import { Hono } from 'hono'

import {
  purgeDocumentFootprint,
  type PurgeDocumentOptions
} from './api/services/documentPurge.service'
import { config } from './config/env'
import { closeChangeSummaryQueue } from './lib/changeSummaryQueue'
import { createChangeSummaryWorker } from './lib/changeSummaryWorker'
import { createEmailPgmqConsumer } from './lib/email/pgmqConsumer'
import { closeEmailQueue, getEmailGatewayHealth } from './lib/email/queue'
import {
  checkEmailProviderConnection,
  createEmailWorker,
  createWorkerEmailEnqueuer,
  drainPendingEmailDlqMoves,
  logEmailConfig
} from './lib/email/worker'
import {
  createExpiringGrantReaper,
  GRANT_EXPIRY_REAPER_INTERVAL_MS,
  GRANT_EXPIRY_REAPER_LOCK_KEY,
  GRANT_EXPIRY_REAPER_LOCK_TTL_S
} from './lib/expiringGrantReaper'
import { captureUnknown, flushObservability } from './lib/instrument'
import { isRecord } from './lib/isRecord'
import { workerLogger } from './lib/logger'
import { metricsContentType, metricsText } from './lib/metrics/registry'
import {
  expiredGrantsReapedTotal,
  grantExpiryReaperLeaseTotal,
  retentionLeaseTotal,
  seedWorkerAlertSeries
} from './lib/metrics/worker'
import { checkDatabaseHealth, prisma, shutdownDatabase } from './lib/prisma'
import { createProcessLifecycle } from './lib/processLifecycle'
import { getPushGatewayHealth, publishPushVapidStatus } from './lib/push/health'
import { createPushPgmqConsumer } from './lib/push/pgmqConsumer'
import { configureVapid } from './lib/push/sender'
import { closeQueues, getStoreQueueOldestWaitingAgeMs } from './lib/queue'
import { checkRedisHealth, disconnectRedis, getRedisClient, waitForRedisReady } from './lib/redis'
import { type LeaseOutcome, withRedisLease } from './lib/redisLease'
import { createRetention } from './lib/retention'
import { createDocumentWorker, drainPendingPostCommitTasks } from './lib/storeDocumentWorker'
import { getServiceRoleClient } from './lib/supabase'
import { closeTrashPurgeQueue } from './lib/trashPurgeQueue'
import { createTrashPurgeWorker } from './lib/trashPurgeWorker'
import { TIMED_OUT, withinTimeout } from './lib/withinTimeout'
import { startWorkerMetricsSampling } from './lib/workerMetricsSampler'

const CLEANUP_INTERVAL_MS = config.worker.idempotencyCleanupIntervalMs
/** An `invalid` email config holds mail, so the worker repeats the line that pages. */
const EMAIL_CONFIG_INVALID_REPEAT_MS = 5 * 60 * 1000

// The entry point schedules; the rules live in lib/retention so a test can
// reach them without booting a worker. Both retention and trashPurgeWorker
// share this single service-role purge adapter.
const supabaseForPurge = getServiceRoleClient()
const purgeFootprint = supabaseForPurge
  ? (target: PurgeDocumentOptions) => purgeDocumentFootprint(prisma, supabaseForPurge, target)
  : null

const retention = createRetention({
  prisma,
  purge: purgeFootprint,
  logger: workerLogger,
  autosaveRetentionDays: config.worker.autosaveRetentionDays,
  deleteRetentionDays: config.worker.deleteRetentionDays
})

const expiringGrantReaper = createExpiringGrantReaper({
  prisma,
  logger: workerLogger
})

let cleanupInterval: ReturnType<typeof setInterval> | null = null
let grantReaperInterval: ReturnType<typeof setInterval> | null = null
let invalidEmailRepeatInterval: ReturnType<typeof setInterval> | null = null

const WORKER_HEALTH_PORT = config.worker.healthPort

const redis = getRedisClient()

if (!redis) {
  workerLogger.error('❌ Redis is required for queue worker. Set REDIS_HOST and REDIS_PORT.')
  captureUnknown(new Error('Worker startup failed: Redis client unavailable'))
  await flushObservability()
  process.exit(1)
}

const isRedisReady = await waitForRedisReady(redis, 10000)
if (!isRedisReady) {
  workerLogger.error('❌ Redis connection timeout - failed to connect within 10s')
  captureUnknown(new Error('Worker startup failed: Redis connection timeout'))
  await flushObservability()
  process.exit(1)
}

workerLogger.info('✅ Redis connection established and ready')

// This is the ONLY place workers should be created - not in rest-api
const documentWorker = createDocumentWorker()
const changeSummaryWorker = config.socialCard.kinds.has('version')
  ? createChangeSummaryWorker()
  : null
const trashPurgeWorker = createTrashPurgeWorker({
  prisma,
  purge: purgeFootprint,
  logger: workerLogger
})

workerLogger.info({
  msg: '🔧 BullMQ document worker started',
  concurrency: config.bullmq.concurrency,
  changeSummaryEnabled: changeSummaryWorker !== null,
  rateLimit: {
    max: config.bullmq.rateLimitMax,
    duration: config.bullmq.rateLimitDuration
  }
})

// Email worker (direct — no gateway wrapper). `invalid` holds mail and repeats the paging log line.
logEmailConfig()
if (!config.security.inviteLinkSecret) {
  workerLogger.warn(
    'INVITE_LINK_SECRET is not set: document-invite emails with dpe_ links will dead-letter'
  )
}
const emailWorker = createEmailWorker({ prisma })
void checkEmailProviderConnection().catch((err: unknown) => {
  workerLogger.error({ err }, 'Email connection check failed')
})
const emailConfigStatus = config.email.delivery.status
if (emailConfigStatus === 'invalid') {
  invalidEmailRepeatInterval = setInterval(logEmailConfig, EMAIL_CONFIG_INVALID_REPEAT_MS)
  invalidEmailRepeatInterval.unref()
}
workerLogger.info(
  { workerEnabled: emailWorker !== null, configStatus: emailConfigStatus },
  '📧 Email worker initialized'
)

// Push runs directly from pgmq -> web-push (no Push BullMQ queue or worker).
const pushStatus = configureVapid()
await publishPushVapidStatus(pushStatus, redis)
if (pushStatus === 'invalid') {
  workerLogger.error('Push VAPID configuration is invalid')
} else if (pushStatus === 'off') {
  workerLogger.info('Push running with VAPID off')
} else {
  workerLogger.info('🔔 Push VAPID ready')
}

const pushConsumer = createPushPgmqConsumer({ prisma })
const emailConsumer = createEmailPgmqConsumer({
  prisma,
  redis,
  queueEmail: createWorkerEmailEnqueuer({ prisma })
})

const pushConsumerStarted = pushStatus === 'ready' && pushConsumer.start()
// `invalid` holds mail: the pgmq messages stay unread until the config is fixed.
const emailConsumerStarted = emailConfigStatus !== 'invalid' && emailConsumer.start()

if (pushConsumerStarted) {
  workerLogger.info('📬 Push notification pgmq consumer started (polling every 2s)')
} else if (pushStatus === 'off') {
  workerLogger.info('Push notification pgmq consumer skipped - VAPID is off')
} else if (pushStatus === 'invalid') {
  workerLogger.error('⚠️ Push notification pgmq consumer not started - VAPID config invalid')
} else {
  workerLogger.warn('⚠️ Push notification pgmq consumer not started - check Supabase config')
}

if (emailConsumerStarted) {
  workerLogger.info('📧 Email notification pgmq consumer started (polling every 2s)')
} else if (emailConfigStatus === 'invalid') {
  workerLogger.warn('⚠️ Email notification pgmq consumer not started - email config invalid')
} else {
  workerLogger.warn('⚠️ Email notification pgmq consumer not started - check Supabase config')
}

// At most one pass per TTL window, not one per replica. The TTL is half the
// interval, so any replica count is capped at two passes per interval. A pass with
// nothing reapable costs 18.2 ms cold, 4.6 ms warm, and 3 SQL statements. Only rows
// past the delete cutoff add a Supabase RPC and an S3 list and delete per document.
const RETENTION_LOCK_KEY = 'retention-sweep-lease'
// Always half the interval, so a tick never blocks on the previous window's lease.
// A fixed floor here ate passes instead: a 60s floor against a 60s interval skips
// every other sweep. A Redis lease, not a Postgres advisory lock, because
// retention.run() spans several connections and opens no transaction.
const RETENTION_LOCK_TTL_S = Math.max(1, Math.floor(CLEANUP_INTERVAL_MS / 2000))

// Track active sweeps so SIGTERM awaits them before closing DB/Redis.
let activeRetention: Promise<LeaseOutcome> | null = null
let activeGrantReaper: Promise<LeaseOutcome> | null = null

// Count every arm; all three are otherwise silent. `retention_lease_total` in
// lib/metrics/worker.ts records why `skipped` cannot be read on its own.
const runRetentionOnce = (): Promise<LeaseOutcome> => {
  if (activeRetention) return activeRetention
  const run = (async () => {
    const outcome = await withRedisLease(
      redis,
      RETENTION_LOCK_KEY,
      RETENTION_LOCK_TTL_S,
      retention.run,
      workerLogger
    )
    retentionLeaseTotal.inc({ outcome })
    return outcome
  })().finally(() => {
    if (activeRetention === run) activeRetention = null
  })
  activeRetention = run
  return run
}

const runGrantReaperOnce = (): Promise<LeaseOutcome> => {
  if (activeGrantReaper) return activeGrantReaper
  const run = (async () => {
    const outcome = await withRedisLease(
      redis,
      GRANT_EXPIRY_REAPER_LOCK_KEY,
      GRANT_EXPIRY_REAPER_LOCK_TTL_S,
      async () => {
        const summary = await expiringGrantReaper.run()
        if (summary.evictedInviteOnly > 0) {
          expiredGrantsReapedTotal.inc({ visibility: 'invite' }, summary.evictedInviteOnly)
        }
        if (summary.downgradedPublic > 0) {
          expiredGrantsReapedTotal.inc({ visibility: 'public' }, summary.downgradedPublic)
        }
      },
      workerLogger
    )
    grantExpiryReaperLeaseTotal.inc({ outcome })
    return outcome
  })().finally(() => {
    if (activeGrantReaper === run) activeGrantReaper = null
  })
  activeGrantReaper = run
  return run
}

// Seed worker alert series before startup retention runs so `retention_lease_total{outcome="ran"}`
// starts at 0 and the first boot sweep counts in Prometheus `increase(...[2h])`.
seedWorkerAlertSeries()

cleanupInterval = setInterval(() => void runRetentionOnce(), CLEANUP_INTERVAL_MS)
// Run once on startup to clean any stale rows
void runRetentionOnce()
grantReaperInterval = setInterval(() => void runGrantReaperOnce(), GRANT_EXPIRY_REAPER_INTERVAL_MS)
void runGrantReaperOnce()
workerLogger.info(
  {
    intervalMs: CLEANUP_INTERVAL_MS,
    grantReaperIntervalMs: GRANT_EXPIRY_REAPER_INTERVAL_MS,
    autosaveRetentionDays: config.worker.autosaveRetentionDays,
    deleteRetentionDays: config.worker.deleteRetentionDays
  },
  '🧹 Idempotency log + autosave version + soft-delete + grant-expiry cleanup scheduled'
)

const stopWorkerMetricsSampling = startWorkerMetricsSampling()

const healthApp = new Hono()

// isRunning()/isPaused() are flags that stay green while BullMQ's fetch loop
// is parked on a dead blocking connection (2026-07-14 outage). Oldest-waiting
// age is the signal that actually tests dequeue-liveness. The 120s is 12x the
// 10s store debounce; retries back off in `delayed`, so they cannot trip this.
const STORE_QUEUE_MAX_WAIT_AGE_MS = 120_000

healthApp.get('/health', async (c) => {
  const docWorkerRunning = documentWorker.isRunning()
  const docWorkerPaused = documentWorker.isPaused()
  const [emailHealth, pushHealth] = await Promise.all([
    getEmailGatewayHealth(),
    getPushGatewayHealth(prisma, { localStatus: pushStatus })
  ])
  const pushConsumerHealth = pushConsumer.getHealth()
  const emailConsumerHealth = emailConsumer.getHealth()

  const [dbHealthy, redisHealthy, storeQueueOldestWaitingAgeMs] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
    // undefined = probe failed; we cannot assert dequeue-liveness → unhealthy.
    getStoreQueueOldestWaitingAgeMs().catch(() => undefined)
  ])
  const storeQueueLive =
    storeQueueOldestWaitingAgeMs !== undefined &&
    (storeQueueOldestWaitingAgeMs === null ||
      storeQueueOldestWaitingAgeMs < STORE_QUEUE_MAX_WAIT_AGE_MS)

  const allHealthy =
    docWorkerRunning &&
    !docWorkerPaused &&
    storeQueueLive &&
    (pushConsumerHealth.running || pushStatus === 'off') &&
    pushStatus !== 'invalid' &&
    // A held consumer is by design under `invalid`; it pages through its own log line.
    (emailConsumerHealth.running || emailConfigStatus === 'invalid') &&
    dbHealthy &&
    redisHealthy

  return c.json(
    {
      status: allHealthy ? 'healthy' : 'unhealthy',
      timestamp: new Date().toISOString(),
      workers: {
        document: {
          running: docWorkerRunning,
          paused: docWorkerPaused,
          queueLive: storeQueueLive,
          oldestWaitingAgeMs: storeQueueOldestWaitingAgeMs ?? null,
          name: documentWorker.name
        },
        email: {
          pending: emailHealth.pending_jobs,
          failed: emailHealth.failed_jobs,
          provider: emailHealth.provider,
          configStatus: emailConfigStatus
        },
        push: {
          pending: pushHealth.pending_jobs,
          failed: pushHealth.failed_jobs,
          vapid_configured: pushHealth.vapid_configured,
          vapid_status: pushStatus,
          sent_last_hour: pushHealth.sent_last_hour
        }
      },
      pgmq_consumers: {
        push: {
          running: pushConsumerHealth.running,
          messagesProcessed: pushConsumerHealth.metrics.messagesProcessed,
          messagesFailed: pushConsumerHealth.metrics.messagesFailed,
          lastPollAt: pushConsumerHealth.metrics.lastPollAt
        },
        email: {
          running: emailConsumerHealth.running,
          messagesProcessed: emailConsumerHealth.metrics.messagesProcessed,
          messagesFailed: emailConsumerHealth.metrics.messagesFailed,
          lastPollAt: emailConsumerHealth.metrics.lastPollAt
        }
      },
      services: {
        redis: redisHealthy ? 'connected' : 'disconnected',
        database: dbHealthy ? 'connected' : 'disconnected'
      }
    },
    allHealthy ? 200 : 503
  )
})

// Prometheus scrape target; internal-only, served on the worker health port.
healthApp.get('/metrics', async (c) => {
  return c.body(await metricsText(), 200, { 'Content-Type': metricsContentType })
})

const healthServer = Bun.serve({
  fetch: healthApp.fetch,
  port: WORKER_HEALTH_PORT,
  hostname: '0.0.0.0'
})

workerLogger.info({
  msg: '💚 Worker health check server started',
  port: healthServer.port,
  url: `http://localhost:${healthServer.port}/health`
})

const SHUTDOWN_TIMEOUT_MS = config.worker.shutdownTimeoutMs

const FATAL_ERRORS = ['EADDRINUSE', 'ERR_WORKER_OUT_OF_MEMORY', 'ENOMEM', 'FATAL']

const isFatalError = (err: unknown): boolean => {
  const message = err instanceof Error ? err.message : String(err)
  const code = isRecord(err) ? err.code : undefined
  return FATAL_ERRORS.some((fatal) => message.includes(fatal) || code === fatal)
}

const lifecycle = createProcessLifecycle({
  name: 'worker',
  logger: workerLogger,
  uncaughtPolicy: {
    threshold: config.worker.errorThreshold,
    windowMs: config.worker.errorWindowMs,
    isFatal: isFatalError
  },
  onShutdown: async () => {
    // 1. Fail health checks and stop recurring timers first.
    healthServer.stop()

    if (cleanupInterval) {
      clearInterval(cleanupInterval)
      cleanupInterval = null
    }
    if (grantReaperInterval) {
      clearInterval(grantReaperInterval)
      grantReaperInterval = null
    }
    if (invalidEmailRepeatInterval) {
      clearInterval(invalidEmailRepeatInterval)
      invalidEmailRepeatInterval = null
    }

    // `doNotWaitActive = true` stops pulling new jobs immediately so active jobs
    // drain via `documentWorker.close()` strictly inside `withinTimeout` below.
    await documentWorker.pause(true)
    workerLogger.info('Document worker paused')

    workerLogger.info({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'Waiting for active jobs to complete...')

    const shutdownPromise = (async () => {
      // 2. Await any in-flight retention or grant-reaper sweeps and metrics sampler ticks.
      await Promise.allSettled([activeRetention, activeGrantReaper, stopWorkerMetricsSampling()])

      // 3. Drain pgmq consumers before closing BullMQ workers/queues so no in-flight
      //    poll enqueues into a closed email queue or writes after DB teardown.
      await Promise.all([pushConsumer.stop(), emailConsumer.stop()])

      // 4. Close documentWorker, then drain tracked post-commit fan-outs / new-doc
      //    emails (which may still touch Supabase or enqueue onto emailQueue), then
      //    close changeSummaryWorker, trashPurgeWorker, and emailWorker, then drain
      //    in-flight DLQ moves.
      await documentWorker.close()
      await drainPendingPostCommitTasks()
      await Promise.all([
        changeSummaryWorker?.close(),
        trashPurgeWorker.close(),
        emailWorker?.close()
      ])
      await drainPendingEmailDlqMoves()

      // 5. Close producer queues and email provider last before DB/Redis shutdown.
      await Promise.all([
        closeQueues(),
        closeChangeSummaryQueue(),
        closeTrashPurgeQueue(),
        closeEmailQueue()
      ])
    })()

    try {
      const outcome = await withinTimeout(shutdownPromise, SHUTDOWN_TIMEOUT_MS)
      if (outcome === TIMED_OUT) {
        workerLogger.warn(
          { timeoutMs: SHUTDOWN_TIMEOUT_MS },
          'Timeout reached - forcing worker shutdown'
        )
      }
    } catch (err) {
      workerLogger.warn({ err }, 'Error while closing workers - continuing shutdown')
    }

    workerLogger.info('All workers closed')

    await shutdownDatabase()
    await disconnectRedis()
  }
})

lifecycle.install()

export { documentWorker, emailWorker }
