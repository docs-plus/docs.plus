import type { MiddlewareHandler } from 'hono'
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client'

import pkg from '../../package.json'
import { APPLY_MODES } from '../modules/document-content/types'
import { BOUNCE_TYPES } from '../types/email.types'
import { UNSUBSCRIBE_ACTIONS } from './unsubscribeToken'

// Kept inline (matching lib/email/queue.ts, lib/changeSummaryQueue.ts, and lib/trashPurgeQueue.ts)
// so metrics.ts stays free of redis/env imports.
const EMAIL_QUEUE_NAME = 'email-notifications'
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

// Live count derived at scrape time, not inc/dec: onConnect fires pre-auth but
// onDisconnect only fires for sockets that finished auth. A rejection storm would
// therefore drift an inc/dec gauge upward forever.
let activeConnectionsProvider: (() => number) | null = null
export const setActiveConnectionsProvider = (fn: () => number): void => {
  activeConnectionsProvider = fn
}

export const wsActiveConnections = new Gauge({
  name: 'ws_active_connections',
  help: 'Currently open WebSocket connections',
  registers: [register],
  collect() {
    if (activeConnectionsProvider) this.set(activeConnectionsProvider())
  }
})

export const wsConnectionsTotal = new Counter({
  name: 'ws_connections_total',
  help: 'Total WebSocket connections opened',
  registers: [register]
})

// Bound to five values so a client-chosen code cannot grow the series. #739's
// post-flip stop rule reads 1006 and 1009 per connection.
const WS_CLOSE_CODES = ['1000', '1001', '1006', '1009'] as const
export const wsCloseCodeLabel = (code: number): string => {
  const label = String(code)
  return (WS_CLOSE_CODES as readonly string[]).includes(label) ? label : 'other'
}

export const wsDisconnectsTotal = new Counter({
  name: 'ws_disconnects_total',
  help: 'WebSocket closes by close code',
  labelNames: ['code'] as const,
  registers: [register]
})

// Labelled so the fail-closed deny is visible too. A metadata lookup that throws
// (wedged pool, Postgres outage) denies every handshake. Without a counter on
// that arm the rejection ratio the alert reads FALLS while the outage runs.
export const wsAuthRejectionsTotal = new Counter({
  name: 'ws_auth_rejections_total',
  help: 'Total WebSocket authentication rejections',
  labelNames: ['reason'] as const,
  registers: [register]
})

export const wsMessagesTotal = new Counter({
  name: 'ws_messages_total',
  help: 'Inbound collaboration messages by protocol type',
  labelNames: ['type'] as const,
  registers: [register]
})

// awareness churn fires on inbound updates AND local/disconnect removals, so this
// over-counts pure inbound traffic — fine for an aggregate cursor-activity signal.
export const wsAwarenessUpdatesTotal = new Counter({
  name: 'ws_awareness_updates_total',
  help: 'Total awareness (presence/cursor) update events',
  registers: [register]
})

export const wsAwarenessFramesDroppedTotal = new Counter({
  name: 'ws_awareness_frames_dropped_total',
  help: 'Awareness frames refused over the size budget',
  registers: [register]
})

// Live count of documents held in memory, read from the Hocuspocus instance at
// scrape time via collect() — drift-proof vs inc/dec on load/unload hooks.
let activeDocumentsProvider: (() => number) | null = null
export const setActiveDocumentsProvider = (fn: () => number): void => {
  activeDocumentsProvider = fn
}

export const wsActiveDocuments = new Gauge({
  name: 'ws_active_documents',
  help: 'Documents currently loaded in server memory',
  registers: [register],
  collect() {
    if (activeDocumentsProvider) this.set(activeDocumentsProvider())
  }
})

// Stored bytes of each loaded room, read at scrape time like ws_active_documents. RSS
// costs about 23.1x stored bytes, so the sum predicts replica memory. The provider
// returns one value per loaded room.
let loadedStateProvider: (() => Iterable<number>) | null = null
export const setLoadedStateProvider = (fn: () => Iterable<number>): void => {
  loadedStateProvider = fn
}

const readLoadedState = (): { sum: number; max: number } => {
  let sum = 0
  let max = 0
  for (const bytes of loadedStateProvider?.() ?? []) {
    sum += bytes
    if (bytes > max) max = bytes
  }
  return { sum, max }
}

export const wsLoadedStateBytes = new Gauge({
  name: 'ws_loaded_state_bytes',
  help: 'Sum of the stored state bytes of every room loaded on this replica',
  registers: [register],
  collect() {
    if (loadedStateProvider) this.set(readLoadedState().sum)
  }
})

export const wsLoadedStateMaxBytes = new Gauge({
  name: 'ws_loaded_state_max_bytes',
  help: 'Stored state bytes of the largest room loaded on this replica',
  registers: [register],
  collect() {
    if (loadedStateProvider) this.set(readLoadedState().max)
  }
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

// Load bracket, onLoadDocument to afterLoadDocument. Priority 1001 (#726 Decision 3) puts
// it outside the Redis extension, so it holds the Postgres fetch and the decode, not the
// Redis subscribe. The ladder runs to 30 s because big pads took 1 to 2.5 s on 2026-11-11.
export const documentLoadDuration = new Histogram({
  name: 'document_load_duration_seconds',
  help: 'Document load time in seconds (fetch + decode)',
  labelNames: ['size_class'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30],
  registers: [register]
})

// Store-hook wall time: the redlock acquire and the enqueue, not the DB write. Priority
// 1001 (#726 Decision 3) keeps the lock release and the 1 s direct-connection sleep out.
// The worker's write is job_duration_seconds{queue=store-documents}. Only the queue-down
// fallback includes a direct write.
export const documentPersistDuration = new Histogram({
  name: 'document_persist_duration_seconds',
  help: 'Hocuspocus store-hook duration in seconds (enqueue overhead, not DB write)',
  labelNames: ['size_class'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
})

// Each fallback is a synchronous Postgres write on the WS event loop (queue
// down/OOM) — sustained increments mean Redis needs attention, not the DB.
export const documentPersistFallbackTotal = new Counter({
  name: 'document_persist_fallback_total',
  help: 'Document saves that bypassed the queue and wrote directly to Postgres',
  registers: [register]
})

// A rejection out of the store hook poisons Hocuspocus's debouncer for the process
// lifetime. That room then never saves and never unloads. The hook therefore gives up
// instead. This counter is the only remaining trace that it happened.
export const documentStoreRejectionsTotal = new Counter({
  name: 'document_store_rejections_total',
  help: 'Document saves the store hook abandoned rather than rethrow, by reason',
  labelNames: ['reason'] as const,
  registers: [register]
})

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

// A DOCX export that loses every image still returns 200 with a readable file,
// so a misconfigured media origin is invisible without this. Alert on a drop
// rate near 1, not on any drop: refusing hostile bytes is the feature working.
export const documentExportImagesDroppedTotal = new Counter({
  name: 'document_export_images_dropped_total',
  help: 'Images removed from a document export rather than embedded, by reason',
  labelNames: ['reason'] as const,
  registers: [register]
})

// Stateless relays refused before broadcast. `oversized` is an anonymous client
// probing the amplifier that OOM-killed replicas before the budget existed.
// `type-not-allowed` and `broadcast-frame` are someone trying to mint the access
// events the webapp obeys. Different alarms, so the reason has to be countable.
export const statelessRelayDroppedTotal = new Counter({
  name: 'stateless_relay_dropped_total',
  help: 'Stateless relay payloads refused before broadcast, by reason',
  labelNames: ['reason'] as const,
  registers: [register]
})

// Each replica sends save and access frames only to its own clients (#758). While its
// subscriber is down, its clients get none, and no other replica covers for it.
export const wsRedisSubscriberReconnectsTotal = new Counter({
  name: 'ws_redis_subscriber_reconnects_total',
  help: 'Times the doc:*:saved and doc:*:access Redis subscriber became ready again',
  registers: [register]
})

// Content API applies, by mode and outcome. `error` covers a wedged store, which
// keeps mutating and broadcasting to live clients while never persisting — the
// operator signal API.md tells callers to watch. Never label by documentId.
export const documentContentApplyTotal = new Counter({
  name: 'document_content_apply_total',
  help: 'Document Content API applies by mode and outcome',
  labelNames: ['mode', 'outcome'] as const,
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

// Last left is the window the digest and the History compare both read. `no-row`
// is ordinary for a visitor with no membership row, and `not-read` is a glance or
// a background-only visit. A rising `error` is neither.
export const documentLastLeftStampsTotal = new Counter({
  name: 'document_last_left_stamps_total',
  help: 'Last left stamp attempts made when a document session closed, by outcome',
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

// Retention sweep arms. `skipped` is the healthy steady state at two replicas,
// so it cannot be read alone: a stuck lease key also produces only `skipped`.
// Alert on the absence of `ran` across the fleet, never on `skipped` rising.
export const retentionLeaseTotal = new Counter({
  name: 'retention_lease_total',
  help: 'Retention sweep attempts by lease outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// A failed card answers a 302 to the Fallback card, never a 5xx, so the HTTP error alerts
// cannot see it. `refused` is an ineligible pad; `fallback` is a kind switched off. `chat-shed`
// hit the read cap; `chat-unavailable` is a Chat or Message card whose chat read timed out or
// failed. `hit`, `render` and `not-modified` split the 200s and 304s, so the cache can be sized.
const SOCIAL_CARD_OUTCOMES = [
  'hit',
  'render',
  'not-modified',
  'fallback',
  'refused',
  'chat-shed',
  'chat-unavailable',
  'slot-shed',
  'error'
] as const
export type SocialCardOutcome = (typeof SOCIAL_CARD_OUTCOMES)[number]

export const socialCardRequestsTotal = new Counter({
  name: 'social_card_requests_total',
  help: 'Social card image requests, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// `timeout`, `error` and `shed` are indefinite. A Chat or Message link then gets the
// Fallback card; a Heading card draws without its chat chip.
// `joined` shared a read already in flight for the same key.
const CHAT_READ_OUTCOMES = [
  'ok',
  'missing',
  'rejected',
  'memo',
  'joined',
  'timeout',
  'error',
  'shed'
] as const
export type ChatReadOutcome = (typeof CHAT_READ_OUTCOMES)[number]

export const socialCardChatReadsTotal = new Counter({
  name: 'social_card_chat_reads_total',
  help: 'Anon chat reads behind a social card, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// Build plus PNG encode, inside the one render slot. Queue wait is not counted.
export const socialCardRenderSeconds = new Histogram({
  name: 'social_card_render_seconds',
  help: 'Social card render time in seconds, by kind',
  labelNames: ['kind'] as const,
  buckets: [0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register]
})

// Only reads that sent a query; a memo hit, a join or a shed costs no round trip.
export const socialCardChatReadSeconds = new Histogram({
  name: 'social_card_chat_read_seconds',
  help: 'Anon chat read round trip in seconds, for reads that sent a query',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5],
  registers: [register]
})

// The service-role member count behind the Document card. `timeout`, `error` and `shed` draw
// the card with no count; `joined` shared a read already in flight for the same pad.
const MEMBER_READ_OUTCOMES = ['ok', 'memo', 'joined', 'timeout', 'error', 'shed'] as const
export type MemberReadOutcome = (typeof MEMBER_READ_OUTCOMES)[number]

export const socialCardMemberReadsTotal = new Counter({
  name: 'social_card_member_reads_total',
  help: 'Service-role member count reads behind a social card, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// Only reads that sent a query; a memo hit, a join or a shed costs no round trip.
export const socialCardMemberReadSeconds = new Histogram({
  name: 'social_card_member_read_seconds',
  help: 'Member count read round trip in seconds, for reads that sent a query',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5],
  registers: [register]
})

// `skipped` changed no row: the data was the same, or a newer head won. `nulled` is a fail-closed
// write after an extract error; `failed` means even that write failed.
const CARD_DATA_WRITE_OUTCOMES = ['ok', 'skipped', 'nulled', 'failed'] as const
export type CardDataWriteOutcome = (typeof CARD_DATA_WRITE_OUTCOMES)[number]

export const socialCardDataWritesTotal = new Counter({
  name: 'social_card_data_writes_total',
  help: 'Worker writes of the stored card data (first blocks and outline), by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// A shed answer is a 200 fallback card or a no-store 204, so no HTTP series can tell it
// from a real miss. One count per refused cold-work slot, on any link route.
export const linkMetadataShedTotal = new Counter({
  name: 'link_metadata_shed_total',
  help: 'Link-metadata cold work refused at once because the in-flight cap was full',
  registers: [register]
})

// A timed-out read is served as a miss. Without this, a Redis stall looks like a cold cache.
// `read` covers the card and pad generation reads; `write` is the card write.
const LINK_CACHE_OPS = ['read', 'write'] as const

export const linkMetadataCacheTimeoutsTotal = new Counter({
  name: 'link_metadata_cache_timeouts_total',
  help: 'Link-metadata Redis calls that passed their time bound, by operation',
  labelNames: ['op'] as const,
  registers: [register]
})

// A joined request runs no stage, so the stage histogram cannot count it. It may have
// joined a leader's cache read, not only a scrape.
export const linkMetadataJoinsTotal = new Counter({
  name: 'link_metadata_joins_total',
  help: 'Link-metadata requests that joined a flight already running for the same cache key',
  registers: [register]
})

// The busy answer is a no-store 204, the same status as a clean miss. This counts the
// chunked-body buffer cap only; a refused cold-work slot counts as shed.
export const linkMetadataImageBusyTotal = new Counter({
  name: 'link_metadata_image_busy_total',
  help: 'Image relays refused because the chunked-body buffer cap was full',
  registers: [register]
})

// The `stages` log field mixes DNS, fetch, read and parse in one duration. `timeout` is the
// stage's own timer; every other non-hit reason is `miss`, and the log keeps the reason.
const LINK_STAGE_SERIES = [
  { stage: 'oembed', outcome: 'hit' },
  { stage: 'oembed', outcome: 'miss' },
  { stage: 'special', outcome: 'hit' },
  { stage: 'special', outcome: 'miss' },
  { stage: 'special', outcome: 'timeout' },
  { stage: 'html', outcome: 'hit' },
  { stage: 'html', outcome: 'miss' },
  { stage: 'html', outcome: 'timeout' }
] as const

export const linkMetadataStageSeconds = new Histogram({
  name: 'link_metadata_stage_seconds',
  help: 'Link-metadata pipeline stage time in seconds, by stage and outcome',
  labelNames: ['stage', 'outcome'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register]
})

// Two Rust reopen triggers read parse time, and the 0.05 edge is the 50 ms lag trigger. The
// slowest crafted 1 MiB page took 29 to 33 ms, and the page cap is 1 MiB.
const LINK_PARSE_PASSES = ['head', 'job-tail'] as const

export const linkMetadataParseSeconds = new Histogram({
  name: 'link_metadata_parse_seconds',
  help: 'HTMLRewriter parse time of one page in seconds, by pass',
  labelNames: ['pass'] as const,
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register]
})

// `skipped`: retention removed the version, or its row is gone.
const CHANGE_SUMMARY_OUTCOMES = ['ok', 'skipped', 'failed'] as const
export type ChangeSummaryOutcome = (typeof CHANGE_SUMMARY_OUTCOMES)[number]

export const changeSummaryWritesTotal = new Counter({
  name: 'change_summary_writes_total',
  help: 'Version change summary jobs, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// The degraded arms matter most here. This is the only rate limit on the revert
// path, and a Redis fault silently drops it back to one budget per process.
export const revertCooldownTotal = new Counter({
  name: 'revert_cooldown_total',
  help: 'history.revert cooldown decisions, by outcome',
  labelNames: ['outcome'] as const,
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

// Size of each merged Y.Doc update applied to a document, a proxy for edit volume.
export const ydocUpdateBytes = new Histogram({
  name: 'ydoc_update_bytes',
  help: 'Size in bytes of each applied Y.Doc update',
  buckets: [64, 256, 1024, 4096, 16384, 65536, 262144, 1048576],
  registers: [register]
})

// #659 phase 1 sizes the sync budget from these two. The top bucket sits past the 16 MiB
// message cap, because one 60 s window can hold several full messages.
const SYNC_BYTES_BUCKETS = [1024, 16384, 262144, 1048576, 4194304, 16777216, 33554432, 67108864]

// The y-sync payload of each inbound sync message, seen in beforeSync.
export const wsSyncMessageBytes = new Histogram({
  name: 'ws_sync_message_bytes',
  help: 'Size in bytes of each inbound sync message payload',
  buckets: SYNC_BYTES_BUCKETS,
  registers: [register]
})

// The peak 60 s sliding sum per connection, once a minute and at the close.
export const wsSyncWindowBytes = new Histogram({
  name: 'ws_sync_window_bytes',
  help: 'Peak sync payload bytes one connection sent in any 60 s window',
  buckets: SYNC_BYTES_BUCKETS,
  registers: [register]
})

// The raw state the store hook sends, before the worker merges and strips it. Largest
// measured head is 12,518,586 B (2026-11-11). The top bucket is 64 MiB because a loaded
// room costs 16.5-17x its snapshot in heap, which already exceeds the 1024 M WS ceiling.
export const documentSnapshotBytes = new Histogram({
  name: 'document_snapshot_bytes',
  help: 'Size in bytes of each stored document snapshot',
  buckets: [256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864],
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

// A superset of the prom-client defaults, so quantiles below 10 s still compare across
// the change. The old ladder stopped at 10 s.
export const jobDuration = new Histogram({
  name: 'job_duration_seconds',
  help: 'Background job processing time in seconds',
  labelNames: ['queue', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120],
  registers: [register]
})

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

// Wall time of each store-job phase, by the incoming state's size class. Not seeded: no
// alert reads it. Their sum should match job_duration_seconds within about 10 %.
export const storeJobPhaseSeconds = new Histogram({
  name: 'store_job_phase_seconds',
  help: 'Store job time in seconds, by phase and incoming state size class',
  labelNames: ['phase', 'size_class'] as const,
  buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60],
  registers: [register]
})

// Queue wait of a store job's first start: processedOn minus the add time. Retries and
// stall reruns are left out: their backoff and lock time are not queue wait. Unlabelled,
// so it starts at 0.
export const storeJobWaitSeconds = new Histogram({
  name: 'store_job_wait_seconds',
  help: 'Time a store job waits in the queue before its first start, in seconds',
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register]
})

export const jobsTotal = new Counter({
  name: 'jobs_total',
  help: 'Total background jobs processed',
  labelNames: ['queue', 'status'] as const,
  registers: [register]
})

// An FCM outage on 2026-08-09 switched devices off, and nobody saw it for two
// months. `failed-count` is counted when the sender writes the value the cleanup
// job switches off on, so it leads the real switch-off by up to 5 minutes.
export const pushSubscriptionsDeactivatedTotal = new Counter({
  name: 'push_subscriptions_deactivated_total',
  help: 'Push subscriptions switched off, by reason: gone (404/410 reply) or failed-count (reached 5 failures)',
  labelNames: ['reason'] as const,
  registers: [register]
})

// BullMQ stamps processedOn/finishedOn in ms; absent only on malformed jobs.
export function recordJobOutcome(
  queue: string,
  status: 'completed' | 'failed' | 'retried' | 'stalled',
  job?: { processedOn?: number; finishedOn?: number }
) {
  jobsTotal.inc({ queue, status })
  if (job?.processedOn && job?.finishedOn) {
    jobDuration.observe({ queue, status }, (job.finishedOn - job.processedOn) / 1000)
  }
}

// A labelled series does not exist until its first inc, so increase() never
// counts that first event. Each process seeds, at startup, the series its alerts
// read. Not at module scope: rest-api imports this file too.
export const seedWsAlertSeries = (): void => {
  for (const reason of ['fallback-save-failed', 'version-collision']) {
    documentStoreRejectionsTotal.inc({ reason }, 0)
  }
  for (const outcome of DOCUMENT_STORE_OUTCOMES) {
    documentStoreOutcomeTotal.inc({ outcome }, 0)
  }
  for (const reason of ['type-not-allowed', 'broadcast-frame']) {
    statelessRelayDroppedTotal.inc({ reason }, 0)
  }
  wsRedisSubscriberReconnectsTotal.inc(0)
  for (const code of [...WS_CLOSE_CODES, 'other']) {
    wsDisconnectsTotal.inc({ code }, 0)
  }
  for (const mode of APPLY_MODES) {
    documentContentApplyTotal.inc({ mode, outcome: 'error' }, 0)
  }
  // realtime-doc-persist-slow and realtime-doc-persist-stalled read the persist series.
  for (const size_class of SIZE_CLASSES) {
    documentPersistDuration.zero({ size_class })
    documentLoadDuration.zero({ size_class })
  }
  // The #659 phase 1 read takes p99 and the top filled bucket over 7 days.
  wsSyncMessageBytes.zero({})
  wsSyncWindowBytes.zero({})
}

export const seedRestAlertSeries = (): void => {
  for (const outcome of SOCIAL_CARD_OUTCOMES) {
    socialCardRequestsTotal.inc({ outcome }, 0)
  }
  for (const outcome of CHAT_READ_OUTCOMES) {
    socialCardChatReadsTotal.inc({ outcome }, 0)
  }
  for (const outcome of MEMBER_READ_OUTCOMES) {
    socialCardMemberReadsTotal.inc({ outcome }, 0)
  }
  // Only this 5xx series: the database-health alert reads it (#710).
  httpRequestsTotal.inc({ method: 'GET', route: '/health/database', status: '503' }, 0)
  // No alert reads these. At production traffic a first event may be the only one in the
  // 7-day read (#792), and increase() never counts a first event.
  for (const op of LINK_CACHE_OPS) {
    linkMetadataCacheTimeoutsTotal.inc({ op }, 0)
  }
  for (const labels of LINK_STAGE_SERIES) {
    linkMetadataStageSeconds.zero(labels)
  }
  for (const pass of LINK_PARSE_PASSES) {
    linkMetadataParseSeconds.zero({ pass })
  }
  for (const bucket of ['mcp-sub', 'mcp-req', 'mcp-auth-503'] as const) {
    for (const reason of ['timeout', 'store-error'] as const) {
      rateLimitFailOpenTotal.inc({ reason, bucket }, 0)
    }
  }
  // #866: the complaint alert and the Admin Delivery card read these.
  for (const type of BOUNCE_TYPES) {
    emailBouncesTotal.inc({ type }, 0)
  }
  for (const action of UNSUBSCRIBE_ACTIONS) {
    emailUnsubscribeActionsTotal.inc({ action }, 0)
  }
  for (const outcome of PUSH_PROMPT_OUTCOMES) {
    for (const platform of PUSH_PROMPT_PLATFORMS) {
      pushPromptOutcomesTotal.inc({ outcome, platform }, 0)
    }
  }
  for (const reason of WEB_VITALS_DROP_REASONS) {
    webVitalsDroppedTotal.inc({ reason }, 0)
  }
}

/**
 * Seeds `jobs_total` alert series for a single BullMQ worker queue at 0 so
 * Prometheus `increase()` captures the very first failure or retry after boot.
 */
export const seedWorkerQueueSeries = (
  queue: string,
  { seedCompleted = false }: { seedCompleted?: boolean } = {}
): void => {
  jobsTotal.inc({ queue, status: 'failed' }, 0)
  jobsTotal.inc({ queue, status: 'retried' }, 0)
  if (seedCompleted) {
    jobsTotal.inc({ queue, status: 'completed' }, 0)
  }
}

export const seedWorkerAlertSeries = (): void => {
  seedWorkerQueueSeries('store-documents')
  // #866: the 7d spam complaint rate alert divides complaints by completed email jobs.
  seedWorkerQueueSeries(EMAIL_QUEUE_NAME, { seedCompleted: true })
  seedWorkerQueueSeries(CHANGE_SUMMARY_QUEUE_NAME)
  seedWorkerQueueSeries(TRASH_PURGE_QUEUE_NAME)
  // Worker records synchronous SMTP permanent bounces via `recordEmailBounce`.
  for (const type of BOUNCE_TYPES) {
    emailBouncesTotal.inc({ type }, 0)
  }
  // Push runs directly from pgmq (no BullMQ queue); seed pgmq failure series for alerts.
  pgmqMessagesTotal.inc({ queue: 'push', status: 'failed' }, 0)
  pgmqMessagesTotal.inc({ queue: 'email', status: 'failed' }, 0)
  for (const reason of ['gone', 'failed-count']) {
    pushSubscriptionsDeactivatedTotal.inc({ reason }, 0)
  }
  for (const outcome of DOCUMENT_STORE_OUTCOMES) {
    documentStoreOutcomeTotal.inc({ outcome }, 0)
  }
  for (const outcome of CARD_DATA_WRITE_OUTCOMES) {
    socialCardDataWritesTotal.inc({ outcome }, 0)
  }
  for (const outcome of CHANGE_SUMMARY_OUTCOMES) {
    changeSummaryWritesTotal.inc({ outcome }, 0)
  }
}

export const queueJobs = new Gauge({
  name: 'queue_jobs',
  help: 'Jobs per queue by state (depth)',
  labelNames: ['queue', 'state'] as const,
  registers: [register]
})

export const pgmqMessagesTotal = new Counter({
  name: 'pgmq_messages_total',
  help: 'Total pgmq messages handled by the consumers',
  labelNames: ['queue', 'status'] as const,
  registers: [register]
})

// Seeded at consumer start and refreshed only by successful reads, so a wedged
// consumer shows as a stale series instead of an absent one.
export const pgmqLastSuccessfulPoll = new Gauge({
  name: 'pgmq_last_successful_poll_timestamp_seconds',
  help: 'Unix time of the last successful pgmq queue read',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const pgmqQueueLength = new Gauge({
  name: 'pgmq_queue_length',
  help: 'Messages currently sitting in each pgmq queue',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const pgmqOldestMessageAge = new Gauge({
  name: 'pgmq_oldest_message_age_seconds',
  help: 'Age of the oldest message in each pgmq queue',
  labelNames: ['queue'] as const,
  registers: [register]
})

export const cronJobLastSuccess = new Gauge({
  name: 'cron_job_last_success_timestamp_seconds',
  help: 'Unix time of the last successful pg_cron job run',
  labelNames: ['jobname'] as const,
  registers: [register]
})

export const mediaWorkspaceMaxUsagePercent = new Gauge({
  name: 'media_workspace_max_usage_percent',
  help: 'Highest media storage quota usage across all workspaces',
  registers: [register]
})

// Tracks the single-slot large-decode gate (>= 4 MiB) in rest-api (#754).
// rest-api runs at LOG_LEVEL=error, so this counter is the observable record.
export const largeDecodeTotal = new Counter({
  name: 'large_decode_total',
  help: 'Large document decode gate attempts, by route and outcome',
  labelNames: ['route', 'outcome'] as const,
  registers: [register]
})

// #866 retention telemetry. Aggregate counts only: no user, document, title or
// content label, and nothing leaves this server. `unfollow_doc` against the
// global categories shows whether the per-document unfollow spares the global
// opt-out. A labelled series does not exist until its first inc, so rest-api
// seeds every pair in `seedRestAlertSeries`.
export const emailUnsubscribeActionsTotal = new Counter({
  name: 'email_unsubscribe_actions_total',
  help: 'Confirmed email unsubscribe applications, by action',
  labelNames: ['action'] as const,
  registers: [register]
})

// The webapp reports the browser permission prompt through POST /api/metrics/push-outcome.
export const PUSH_PROMPT_OUTCOMES = ['enabled', 'denied', 'dismissed'] as const
export const PUSH_PROMPT_PLATFORMS = ['desktop', 'android', 'ios-pwa'] as const
export type PushPromptOutcome = (typeof PUSH_PROMPT_OUTCOMES)[number]
export type PushPromptPlatform = (typeof PUSH_PROMPT_PLATFORMS)[number]

export const pushPromptOutcomesTotal = new Counter({
  name: 'push_prompt_outcomes_total',
  help: 'Push permission prompt results reported by the webapp, by outcome and platform',
  labelNames: ['outcome', 'platform'] as const,
  registers: [register]
})

// POST /api/web-vitals records real-user timings. Nineteen buckets cover every web.dev
// threshold from 0.1 s to 30 s while capping Prometheus series count.
export const WEB_VITALS_NAMES = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const
export const WEB_VITALS_ROUTE_GROUPS = ['home', 'pad', 'other'] as const
export const WEB_VITALS_DEVICES = ['mobile', 'desktop'] as const
export const WEB_VITALS_DROP_REASONS = ['origin', 'rate', 'parse', 'invalid', 'range'] as const
export type WebVitalsName = (typeof WEB_VITALS_NAMES)[number]
export type WebVitalsTimeName = Exclude<WebVitalsName, 'CLS'>
export type WebVitalsRouteGroup = (typeof WEB_VITALS_ROUTE_GROUPS)[number]
export type WebVitalsDevice = (typeof WEB_VITALS_DEVICES)[number]
export type WebVitalsDropReason = (typeof WEB_VITALS_DROP_REASONS)[number]

export const webVitalsSeconds = new Histogram({
  name: 'web_vitals_seconds',
  help: 'Real-user Web Vitals timings in seconds, by metric, route group, and device',
  labelNames: ['name', 'route_group', 'device'] as const,
  buckets: [0.1, 0.2, 0.25, 0.5, 0.8, 1, 1.5, 1.8, 2, 2.5, 3, 4, 5, 6, 7.5, 10, 15, 20, 30],
  registers: [register]
})

export const webVitalsCls = new Histogram({
  name: 'web_vitals_cls',
  help: 'Real-user Cumulative Layout Shift score, by route group and device',
  labelNames: ['route_group', 'device'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1],
  registers: [register]
})

export const webVitalsDroppedTotal = new Counter({
  name: 'web_vitals_dropped_total',
  help: 'Web Vitals beacons dropped before observation, by reason',
  labelNames: ['reason'] as const,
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

/** Process-lifetime unsubscribe breakdown read by Admin Delivery summary. */
export interface EmailUnsubscribeCounts {
  since: string
  unfollowDoc: number
  /** Global opt-outs: `digest`, `mentions`, `replies`, `reactions`, and `all`. */
  globalCategory: number
  weekly: number
  undo: number
}

const GLOBAL_UNSUBSCRIBE_ACTIONS = new Set(['digest', 'mentions', 'replies', 'reactions', 'all'])
const metricsProcessStartedAt = new Date().toISOString()

export async function readEmailUnsubscribeCounts(): Promise<EmailUnsubscribeCounts> {
  const { values } = await emailUnsubscribeActionsTotal.get()
  const counts: EmailUnsubscribeCounts = {
    since: metricsProcessStartedAt,
    unfollowDoc: 0,
    globalCategory: 0,
    weekly: 0,
    undo: 0
  }
  for (const { labels, value } of values) {
    const action = String(labels.action)
    if (action === 'unfollow_doc') counts.unfollowDoc += value
    else if (action === 'weekly') counts.weekly += value
    else if (action === 'undo') counts.undo += value
    else if (GLOBAL_UNSUBSCRIBE_ACTIONS.has(action)) counts.globalCategory += value
  }
  return counts
}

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
