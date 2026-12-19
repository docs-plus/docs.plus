import { Counter, Gauge, Histogram } from 'prom-client'

import { APPLY_MODES } from '../../modules/document-content/types'
import {
  DOCUMENT_STORE_OUTCOMES,
  documentStoreOutcomeTotal,
  register,
  SIZE_CLASSES
} from './registry'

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

// Bound to six values so a client-chosen code cannot grow the series. #739 reads
// 1006 and 1009; #836 tracks policy closes on 1008.
const WS_CLOSE_CODES = ['1000', '1001', '1006', '1008', '1009'] as const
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

// Last left is the window the digest and the History compare both read. `no-row`
// is ordinary for a visitor with no membership row, and `not-read` is a glance or
// a background-only visit. A rising `error` is neither.
export const documentLastLeftStampsTotal = new Counter({
  name: 'document_last_left_stamps_total',
  help: 'Last left stamp attempts made when a document session closed, by outcome',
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

// Connections closed with 1008 after exceeding WS_SYNC_BUDGET_BYTES (#836).
export const wsSyncBudgetExceededTotal = new Counter({
  name: 'ws_sync_budget_exceeded_total',
  help: 'WebSocket connections closed for exceeding the per-connection sync byte budget',
  registers: [register]
})

// Connections closed after Bun.serve send() returned 0 on backpressure (#702).
export const wsBackpressureDropsTotal = new Counter({
  name: 'ws_backpressure_drops_total',
  help: 'WebSocket connections closed because an outbound frame hit the backpressure limit',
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

// A labelled series does not exist until its first inc, so increase() never
// counts that first event. Each process seeds, at startup, the series its alerts
// read.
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
  // The #659 read takes p99 and the top filled bucket over 7 days.
  wsSyncMessageBytes.zero({})
  wsSyncWindowBytes.zero({})
  wsSyncBudgetExceededTotal.inc(0)
  wsBackpressureDropsTotal.inc(0)
  // #243: realtime-revert-cooldown-degraded reads degraded-* outcomes.
  for (const outcome of ['degraded-timeout', 'degraded-store-error'] as const) {
    revertCooldownTotal.inc({ outcome }, 0)
  }
}
