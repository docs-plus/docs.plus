import type { beforeSyncPayload, Extension, onDisconnectPayload } from '@hocuspocus/server'

import { config } from '../config/env'
import { wsLogger } from '../lib/logger'
import { wsSyncBudgetExceededTotal, wsSyncMessageBytes, wsSyncWindowBytes } from '../lib/metrics/ws'

const WINDOW_SECONDS = 60
const SYNC_STEP_2 = 1
const SYNC_UPDATE = 2

export const SYNC_BUDGET_CLOSE_CODE = 1008
export const SYNC_BUDGET_CLOSE_REASON = 'Sync byte budget exceeded'

/** Per-connection sync bytes over a sliding 60 s window in one-second buckets (#659, #836). */
export type SyncWindow = {
  bytes: number[]
  second: number[]
  periodStart: number
  peak: number
}

type SyncContext = {
  syncWindow?: SyncWindow
  syncBudgetWindow?: SyncWindow
  firstSyncStep2Exempted?: boolean
  firstUpdateExempted?: boolean
}

const createSyncWindow = (nowMs: number): SyncWindow => ({
  bytes: new Array(WINDOW_SECONDS).fill(0),
  second: new Array(WINDOW_SECONDS).fill(-Infinity),
  periodStart: nowMs,
  peak: 0
})

const rollingSum = (w: SyncWindow, nowSecond: number): number => {
  let sum = 0
  for (let i = 0; i < WINDOW_SECONDS; i++) {
    if (nowSecond - w.second[i] < WINDOW_SECONDS) sum += w.bytes[i]
  }
  return sum
}

const recordWindowBytes = (
  w: SyncWindow,
  nowMs: number,
  bytes: number
): { sum: number; closedPeak: number | null } => {
  const nowSecond = Math.floor(nowMs / 1000)
  const slot = nowSecond % WINDOW_SECONDS
  if (w.second[slot] !== nowSecond) {
    w.second[slot] = nowSecond
    w.bytes[slot] = 0
  }
  w.bytes[slot] += bytes
  const sum = rollingSum(w, nowSecond)

  if (nowMs - w.periodStart < WINDOW_SECONDS * 1000) {
    w.peak = Math.max(w.peak, sum)
    return { sum, closedPeak: null }
  }
  const closedPeak = w.peak
  w.periodStart = nowMs
  w.peak = sum
  return { sum, closedPeak }
}

/**
 * Adds one message and returns the peak rolling sum of the minute it closed, or null.
 * One peak per connection per minute keeps the histogram count to one sample a minute.
 */
export const chargeSyncWindow = (
  context: SyncContext,
  nowMs: number,
  bytes: number
): number | null => {
  let w = context.syncWindow
  if (!w) {
    w = createSyncWindow(nowMs)
    context.syncWindow = w
  }
  return recordWindowBytes(w, nowMs, bytes).closedPeak
}

/** Clears per-connection sync windows once and returns the open telemetry peak. */
export const endSyncWindow = (context: SyncContext | undefined): number | null => {
  if (!context) return null
  const w = context.syncWindow
  delete context.syncWindow
  delete context.syncBudgetWindow
  delete context.firstSyncStep2Exempted
  delete context.firstUpdateExempted
  return w ? w.peak : null
}

/**
 * Tracks inbound sync bytes and enforces WS_SYNC_BUDGET_BYTES on awaited beforeSync (#836).
 * Exempts each connection's first SyncStep2 and first Update so large reconnects never trip.
 */
export const createSyncBytesExtension = (
  getBudgetBytes: () => number = () => config.hocuspocus.syncBudgetBytes,
  now: () => number = () => Date.now()
): Extension => ({
  async beforeSync({ payload, context, type, documentName, connection }: beforeSyncPayload) {
    const syncCtx = context as SyncContext
    const bytes = payload.byteLength
    const nowMs = now()

    wsSyncMessageBytes.observe(bytes)
    const closed = chargeSyncWindow(syncCtx, nowMs, bytes)
    if (closed !== null) wsSyncWindowBytes.observe(closed)

    const budgetBytes = getBudgetBytes()
    if (budgetBytes <= 0) return

    if (type === SYNC_STEP_2 && !syncCtx.firstSyncStep2Exempted) {
      syncCtx.firstSyncStep2Exempted = true
      return
    }
    if (type === SYNC_UPDATE && !syncCtx.firstUpdateExempted) {
      syncCtx.firstUpdateExempted = true
      return
    }

    let budgetWindow = syncCtx.syncBudgetWindow
    if (!budgetWindow) {
      budgetWindow = createSyncWindow(nowMs)
      syncCtx.syncBudgetWindow = budgetWindow
    }
    const { sum } = recordWindowBytes(budgetWindow, nowMs, bytes)
    if (sum <= budgetBytes) return

    wsSyncBudgetExceededTotal.inc()
    wsLogger.warn(
      {
        documentName,
        socketId: connection.socketId,
        windowBytes: sum,
        budgetBytes,
        messageBytes: bytes
      },
      'Closing WebSocket connection: sync byte budget exceeded'
    )
    // Connection.close() only sends a Hocuspocus CLOSE frame; close the socket directly.
    try {
      connection.webSocket.close(SYNC_BUDGET_CLOSE_CODE, SYNC_BUDGET_CLOSE_REASON)
    } catch {
      // Socket already closing; still throw so MessageReceiver skips applying this frame.
    }
    throw { code: SYNC_BUDGET_CLOSE_CODE, reason: SYNC_BUDGET_CLOSE_REASON }
  },

  async onDisconnect({ context }: onDisconnectPayload) {
    const peak = endSyncWindow(context)
    if (peak !== null) wsSyncWindowBytes.observe(peak)
  }
})

export const syncBytesExtension: Extension = createSyncBytesExtension()
