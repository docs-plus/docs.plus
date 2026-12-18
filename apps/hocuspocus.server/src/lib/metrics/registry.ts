import type { MiddlewareHandler } from 'hono'
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client'

import pkg from '../../../package.json'

// Kept inline (matching lib/email/queue.ts, lib/changeSummaryQueue.ts, and lib/trashPurgeQueue.ts)
// so metrics/registry.ts stays free of redis/env imports.
export const EMAIL_QUEUE_NAME = 'email-notifications'
export const CHANGE_SUMMARY_QUEUE_NAME = 'version-change-summary'
export const TRASH_PURGE_QUEUE_NAME = 'trash-purge'

// One shared registry for every service; runtime defaults (heap, RSS, CPU,
// event-loop lag, GC where Bun exposes them) attach here once at import time.
export const register = new Registry()
collectDefaultMetrics({ register })

// Constant 1; version prefers the deploy-injected GIT_HASH, service mirrors the
// SENTRY_ROLE split used by instrument.ts.
export const buildInfo = new Gauge({
  name: 'docsplus_build_info',
  help: 'Build metadata for the running service (always 1)',
  labelNames: ['version', 'service'] as const,
  registers: [register]
})
buildInfo.set(
  {
    version: process.env.GIT_HASH || pkg.version,
    service: process.env.SENTRY_ROLE || 'hocuspocus'
  },
  1
)

// The ladder runs to 60 because the REST server sets `idleTimeout: 60`. Stopping
// at 5 put every request between 5 s and that ceiling in one overflow bucket.
// histogram_quantile could then never report a p95 above 5 s.
export const httpRequestDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [register]
})

export const httpRequestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [register]
})

// Size classes of a stored or loaded Yjs state. Few, fixed values keep the label
// bounded. Edges are 1 MiB, 4 MiB and 16 MiB.
export const SIZE_CLASSES = ['lt1m', '1to4m', '4to16m', 'ge16m'] as const
export type SizeClass = (typeof SIZE_CLASSES)[number]

export const sizeClass = (bytes: number): SizeClass => {
  if (bytes < 1048576) return 'lt1m'
  if (bytes < 4194304) return '1to4m'
  if (bytes < 16777216) return '4to16m'
  return 'ge16m'
}

export const STORE_JOB_PHASES = [
  'state_fetch',
  'lock_wait',
  'head_read',
  'merge_strip',
  'insert',
  'commit',
  'card'
] as const
export type StoreJobPhase = (typeof STORE_JOB_PHASES)[number]

// #703 seeded all four. `unchanged` and `head-moved` move since #704; `coalesced`
// reads 0 until #706. The worker and the queue-down fallback both count, so a panel
// sums both jobs.
export const DOCUMENT_STORE_OUTCOMES = ['inserted', 'unchanged', 'coalesced', 'head-moved'] as const
export const documentStoreOutcomeTotal = new Counter({
  name: 'document_store_outcome_total',
  help: 'Document saves by what they did to the version rows, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// The stored size: the version row after merge and strip. Unlabelled on purpose. The
// worker and the queue-down fallback observe it once per committed row.
export const documentHeadBytes = new Histogram({
  name: 'document_head_bytes',
  help: 'Size of each stored version row, after merge and strip',
  buckets: [65536, 262144, 1048576, 4194304, 8388608, 16777216, 67108864],
  registers: [register]
})

// One read decides who a content change is allowed to mute. Every degraded arm
// returns no ids, so `timeout`, `error` and `no-client` look exactly like the
// `empty` room they are counted apart from. Read them together or the feature
// can stop muting anyone and still look healthy.
export const documentOccupancyReadsTotal = new Counter({
  name: 'document_occupancy_reads_total',
  help: 'Occupancy reads taken before a content-change fan-out, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// A lost register or refresh mutes nobody, which is the safe direction. A lost
// release leaves a dead socket present until the 45 s stale bound prunes it.
export const documentOccupancyWritesTotal = new Counter({
  name: 'document_occupancy_writes_total',
  help: 'Occupancy set writes by operation and outcome',
  labelNames: ['op', 'outcome'] as const,
  registers: [register]
})

// Every save ends in exactly one outcome. `none-notified` means no NEW carrier:
// readers were present, muted, or still hold an unread one from the last 24 h.
export const contentChangeFanoutTotal = new Counter({
  name: 'content_change_fanout_total',
  help: 'Content-change fan-outs after a save, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// Rate limiter fail-opens, by reason. Before the timeout arm a slow Redis held
// requests for 60s, which tripped the p95 latency alert. It now answers in well
// under a second, so that alert stays quiet and no rule matches a level-40 warn.
// This counter is the only remaining trace.
export const rateLimitFailOpenTotal = new Counter({
  name: 'rate_limit_fail_open_total',
  help: 'Requests allowed through because the rate limiter could not decide, by reason',
  labelNames: ['reason', 'bucket'] as const,
  registers: [register]
})

// The gauge that reads this cache lives in lib/auth.ts, beside the Map it
// measures. Registered here it published 0 from the worker, which never imports
// auth.ts, and a constant 0 dilutes any average across scrape jobs.
export const authTokenCacheLookupsTotal = new Counter({
  name: 'auth_token_cache_lookups_total',
  help: 'Supabase token lookups by result: hit is served from cache, miss is not. Concurrent misses of one token share one Auth call.',
  labelNames: ['result'] as const,
  registers: [register]
})

// Tracks the single-slot large-decode gate (>= 4 MiB) in rest-api and worker (#754).
// rest-api runs at LOG_LEVEL=error, so this counter is the observable record.
export const largeDecodeTotal = new Counter({
  name: 'large_decode_total',
  help: 'Large document decode gate attempts, by route and outcome',
  labelNames: ['route', 'outcome'] as const,
  registers: [register]
})

// Bounce and spam complaint counts recorded by `recordEmailBounce` (Resend webhook,
// POST /api/email/bounce, and synchronous SMTP worker bounces). Paired with worker
// `jobs_total{queue="email-notifications",status="completed"}` in the Grafana rolling
// 7d > 0.10% spam complaint alert.
export const emailBouncesTotal = new Counter({
  name: 'email_bounces_total',
  help: 'Recorded email bounces and spam complaints, by type',
  labelNames: ['type'] as const,
  registers: [register]
})

export const metricsContentType = register.contentType

export const metricsText = (): Promise<string> => register.metrics()

// Times each request and records duration + count, labelled by the matched route
// pattern (never the raw path) to keep label cardinality bounded.
export const httpMetricsMiddleware = (): MiddlewareHandler => async (c, next) => {
  const stop = httpRequestDuration.startTimer()
  try {
    await next()
  } finally {
    const route = c.req.routePath ?? 'unmatched'
    const labels = { method: c.req.method, route, status: String(c.res.status) }
    stop(labels)
    httpRequestsTotal.inc(labels)
  }
}
