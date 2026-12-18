/**
 * Shared poll/ack/metrics/lifecycle for Supabase pgmq queues. Email and push
 * inject only their RPC names, optional batch prefetcher, and per-message mapping;
 * everything else is here.
 *
 * Strictly `hocuspocus-worker`-only — NEVER import from `rest-api`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Logger } from 'pino'

import type { PrismaClient } from '../generated/prisma/client'
import { chunkIds as sliceChunks, mapWithConcurrency } from './concurrency'
import { captureOnce } from './instrument'
import { pgmqLastSuccessfulPoll, pgmqMessagesTotal } from './metrics/worker'
import { type PadLinkRow, readPadLinkRows } from './padLink'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

export type PgmqRpcClient = Pick<SupabaseClient, 'rpc' | 'from'>

/** Caps PostgREST `.in(...)` URL chunks (< 8 KB query-string ceiling, avoiding 414 URI Too Long). */
export const PGMQ_IN_CHUNK_SIZE = 100

/** PostgREST `db-max-rows` ceiling; 1:N / M:N prefetches >= this fall back individually. */
export const POSTGREST_MAX_ROWS = 1000

/** Splits an array into fixed-size chunks (defaults to `PGMQ_IN_CHUNK_SIZE`). */
export function chunkIds<T>(items: readonly T[], size = PGMQ_IN_CHUNK_SIZE): T[][] {
  return sliceChunks(items, size)
}

/**
 * Deduplicates concurrent and repeated async lookups within one pgmq poll batch.
 * Never poisons the cache on rejection, and evicts resolved values when `shouldCache`
 * returns `false` (e.g., transient `'busy'` decode refusals) so sibling messages can retry.
 */
export function cachedInBatch<T>(
  batchCache: Map<string, unknown>,
  key: string,
  load: () => Promise<T>,
  shouldCache?: (value: T) => boolean
): Promise<T> {
  const cached = batchCache.get(key)
  if (cached) return cached as Promise<T>

  const flight = load()
  flight.then(
    (value) => {
      if (shouldCache && !shouldCache(value) && batchCache.get(key) === flight) {
        batchCache.delete(key)
      }
    },
    () => {
      if (batchCache.get(key) === flight) batchCache.delete(key)
    }
  )
  batchCache.set(key, flight)
  return flight
}

/**
 * Batched active-message lookup replacing per-message `isMessageActive`.
 * Pre-filters with `isUuid` before `.in('id', chunk)` (<=100 IDs/chunk) so one malformed
 * string never throws Postgres `22P02` for the entire batch.
 */
export async function readActiveMessageIds(
  client: Pick<SupabaseClient, 'from'>,
  messageIds: readonly string[]
): Promise<ReadonlySet<string>> {
  const validIds = [...new Set(messageIds.filter(isUuid))]
  if (validIds.length === 0) return new Set<string>()

  const chunks = chunkIds(validIds, PGMQ_IN_CHUNK_SIZE)
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await client
        .from('messages')
        .select('id')
        .in('id', chunk)
        .is('deleted_at', null)
      if (error) throw error
      return (data ?? []) as Array<{ id: string }>
    })
  )

  const active = new Set<string>()
  for (const rows of results) {
    for (const row of rows) {
      if (row.id) active.add(row.id)
    }
  }
  return active
}

/** Single-message fallback when `activeMessageIds` prefetch failed or `messageId` is non-UUID. */
export function readMessageActiveSingle(
  client: PgmqRpcClient,
  messageId: string,
  batchCache: Map<string, unknown>
): Promise<boolean> {
  return cachedInBatch(batchCache, `msg-active:${messageId}`, async () => {
    const { data, error } = await client
      .from('messages')
      .select('deleted_at')
      .eq('id', messageId)
      .maybeSingle()
    if (error) throw error
    return data !== null && data.deleted_at === null
  })
}

/** Loads `DocumentMetadata` link rows into a map (`null` for missing IDs). */
export async function prefetchPadLinkMap(
  prisma: Pick<PrismaClient, 'documentMetadata'>,
  documentIds: readonly string[],
  target = new Map<string, PadLinkRow | null>()
): Promise<Map<string, PadLinkRow | null>> {
  if (documentIds.length === 0) return target
  const rows = await readPadLinkRows(prisma, [...documentIds])
  for (const id of documentIds) target.set(id, null)
  for (const row of rows) target.set(row.documentId, row)
  return target
}

/** Resolves one pad link row from the batch prefetch map or falls back to a per-batch cached read. */
export function resolvePadRow(
  prisma: Pick<PrismaClient, 'documentMetadata'>,
  documentId: string,
  ctx: { batch?: { padRows?: Map<string, PadLinkRow | null> }; batchCache: Map<string, unknown> }
): Promise<PadLinkRow | null> {
  const padRows = ctx.batch?.padRows
  if (padRows?.has(documentId)) {
    return Promise.resolve(padRows.get(documentId) ?? null)
  }
  return cachedInBatch(ctx.batchCache, `pad:${documentId}`, async () => {
    const rows = await readPadLinkRows(prisma, [documentId])
    return rows[0] ?? null
  })
}

/** Unwraps a fulfilled `Promise.allSettled` entry or logs a warning and returns `undefined`. */
export function settleOrWarn<T>(
  result: PromiseSettledResult<T>,
  logger: Logger,
  message: string
): T | undefined {
  if (result.status === 'fulfilled') return result.value
  logger.warn({ err: result.reason }, message)
  return undefined
}

export interface PrefetchChunkedMapOptions<TRow, TValue> {
  ids: readonly string[]
  chunkSize?: number
  /** Pre-filter IDs with `isUuid` before `.in(...)` (leave false for `varchar` keys like `channels.id`). */
  filterUuid?: boolean
  /** Skip chunks returning `>= maxRows` rows (or `{ truncated: true }`) for per-item fallback. */
  maxRows?: number
  fetchChunk: (chunk: string[]) => Promise<TRow[] | { rows: TRow[]; truncated?: boolean }>
  emptyValue: () => TValue
  applyRow: (map: Map<string, TValue>, row: TRow) => void
  logger: Logger
  label: string
}

/**
 * Chunked `Promise.allSettled` batch prefetcher with opt-in UUID filtering and
 * PostgREST row-cap isolation. Returns `undefined` when every chunk fails or truncates.
 */
export async function prefetchChunkedMap<TRow, TValue>(
  options: PrefetchChunkedMapOptions<TRow, TValue>
): Promise<Map<string, TValue> | undefined> {
  const filtered = options.filterUuid ? options.ids.filter(isUuid) : options.ids
  const uniqueIds = [...new Set(filtered.filter(Boolean))]
  if (uniqueIds.length === 0) return new Map()

  const chunks = chunkIds(uniqueIds, options.chunkSize ?? PGMQ_IN_CHUNK_SIZE)
  const settled = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const result = await options.fetchChunk(chunk)
      const rows = Array.isArray(result) ? result : result.rows
      const truncated =
        (!Array.isArray(result) && Boolean(result.truncated)) ||
        (options.maxRows !== undefined && rows.length >= options.maxRows)
      return { chunk, rows, truncated }
    })
  )

  const map = new Map<string, TValue>()
  let anySucceeded = false
  for (const res of settled) {
    if (res.status !== 'fulfilled') {
      options.logger.warn({ err: res.reason }, `${options.label} prefetch chunk failed`)
      continue
    }
    if (res.value.truncated) {
      options.logger.warn(
        { keys: res.value.chunk.length, cap: options.maxRows ?? POSTGREST_MAX_ROWS },
        `${options.label} hit PostgREST row cap; falling back individually`
      )
      continue
    }
    anySucceeded = true
    for (const id of res.value.chunk) map.set(id, options.emptyValue())
    for (const row of res.value.rows) options.applyRow(map, row)
  }
  return anySucceeded ? map : undefined
}

export interface PgmqMessage<TPayload> {
  msg_id: number
  read_ct?: number
  payload: TPayload
  enqueued_at: string
}

export interface PgmqConsumerMetrics {
  messagesProcessed: number
  messagesFailed: number
  lastPollAt: Date | null
  lastMessageAt: Date | null
  consecutiveEmptyPolls: number
}

export interface PgmqBatchContext {
  getClient: () => PgmqRpcClient | null
  /** Fresh per poll batch and discarded when the batch settles. */
  batchCache: Map<string, unknown>
}

/** Helpers exposed to processMessage so handlers reuse the shared client, per-batch cache, and prefetched batch. */
export interface PgmqConsumerContext<TBatch = undefined> extends PgmqBatchContext {
  readCt: number
  batch: TBatch
}

export interface PgmqConsumerOptions<TPayload, TBatch = undefined> {
  /** Human label used in log lines, e.g. 'email' or 'push'. */
  label: string
  logger: Logger
  /** RPC that reads + leases a batch (consume_email_queue / consume_push_queue). */
  readRpc: string
  /** RPC that removes an acked message (ack_email_message / ack_push_message). */
  ackRpc: string
  pollIntervalMs: number
  batchSize: number
  visibilityTimeout: number
  /** Bounded in-batch message concurrency (defaults to batchSize). */
  concurrency?: number
  /**
   * Max pgmq deliveries (`read_ct`) before a failing message is poisoned-acked.
   * Stops poison messages looping forever across visibility windows.
   */
  maxReadCount?: number
  /** Injectable adapter seam for in-process testing; defaults to `getServiceRoleClient`. */
  getClient?: () => PgmqRpcClient | null
  /** Runs once per leased batch before `processMessage`. Every slice uses `Promise.allSettled`; never throws. */
  prepareBatch?: (
    messages: readonly PgmqMessage<TPayload>[],
    ctx: PgmqBatchContext
  ) => Promise<TBatch>
  /** Optional hook run before acking a poisoned message (e.g. settle Supabase rows). */
  onPoison?: (
    payload: TPayload,
    msgId: number,
    readCt: number,
    ctx: PgmqConsumerContext<TBatch>
  ) => Promise<void>
  /**
   * Map + handle one message. Returning true counts it processed; the consumer
   * owns the ack and metrics so handlers cannot drift on those.
   */
  processMessage: (
    payload: TPayload,
    msgId: number,
    ctx: PgmqConsumerContext<TBatch>
  ) => Promise<boolean>
}

export interface PgmqConsumer {
  start: () => boolean
  stop: () => Promise<void>
  /** Runs a single poll cycle deterministically (useful for in-process batch tests). */
  pollOnce: () => Promise<void>
  getHealth: () => { running: boolean; metrics: PgmqConsumerMetrics }
}

export function createPgmqConsumer<TPayload, TBatch = undefined>(
  options: PgmqConsumerOptions<TPayload, TBatch>
): PgmqConsumer {
  const {
    label,
    logger,
    readRpc,
    ackRpc,
    pollIntervalMs,
    batchSize,
    visibilityTimeout,
    maxReadCount
  } = options
  const concurrency = Math.max(1, options.concurrency ?? batchSize)

  let defaultClient: PgmqRpcClient | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let activePoll: Promise<void> | null = null
  let started = false
  let isProcessing = false
  let isShuttingDown = false

  // Empty-poll backoff: double the base interval up to a cap so an idle queue
  // stops hammering the read RPC. `consecutiveEmptyPolls` resets on any non-empty
  // poll, which drops the next delay straight back to the base.
  const BACKOFF_CAP_MS = Math.max(pollIntervalMs, 10_000)
  function nextDelayMs(): number {
    if (metrics.consecutiveEmptyPolls === 0) return pollIntervalMs
    const grown = pollIntervalMs * 2 ** Math.min(metrics.consecutiveEmptyPolls, 10)
    return Math.min(grown, BACKOFF_CAP_MS)
  }

  function scheduleNextPoll(): void {
    if (isShuttingDown || !started) return
    pollTimer = setTimeout(runPollCycle, nextDelayMs())
  }

  function runPollCycle(): void {
    pollTimer = null
    const run = pollQueue().finally(() => {
      if (activePoll === run) activePoll = null
      scheduleNextPoll()
    })
    activePoll = run
  }

  const metrics: PgmqConsumerMetrics = {
    messagesProcessed: 0,
    messagesFailed: 0,
    lastPollAt: null,
    lastMessageAt: null,
    consecutiveEmptyPolls: 0
  }

  function getClient(): PgmqRpcClient | null {
    if (options.getClient) return options.getClient()
    if (defaultClient) return defaultClient

    defaultClient = getServiceRoleClient()
    if (!defaultClient) {
      logger.warn(`Supabase not configured - ${label} pgmq consumer will not start`)
    }
    return defaultClient
  }

  async function readQueue(): Promise<PgmqMessage<TPayload>[]> {
    const client = getClient()
    if (!client) return []

    try {
      const { data, error } = await client.rpc(readRpc, {
        p_batch_size: batchSize,
        p_visibility_timeout: visibilityTimeout
      })
      if (error) {
        logger.error({ error }, `Failed to read ${label} queue`)
        captureOnce(`pgmq:${label}:read`, error, {
          tags: { surface: 'pgmq', phase: 'read', label }
        })
        return []
      }
      // Only a successful read refreshes the gauge; failed polls leave it stale.
      pgmqLastSuccessfulPoll.set({ queue: label }, Date.now() / 1000)
      return (data || []) as PgmqMessage<TPayload>[]
    } catch (err) {
      logger.error({ err }, `Error reading ${label} queue`)
      captureOnce(`pgmq:${label}:read`, err, { tags: { surface: 'pgmq', phase: 'read', label } })
      return []
    }
  }

  async function ackMessage(msgId: number): Promise<boolean> {
    const client = getClient()
    if (!client) return false

    try {
      const { error } = await client.rpc(ackRpc, { p_msg_id: msgId })
      if (error) {
        logger.error({ error, msgId }, `Failed to ack ${label} message`)
        captureOnce(`pgmq:${label}:ack`, error, {
          tags: { surface: 'pgmq', phase: 'ack', label, msgId: String(msgId) }
        })
        return false
      }
      return true
    } catch (err) {
      logger.error({ err, msgId }, `Error acking ${label} message`)
      captureOnce(`pgmq:${label}:ack`, err, {
        tags: { surface: 'pgmq', phase: 'ack', label, msgId: String(msgId) }
      })
      return false
    }
  }

  async function dropPoison(
    message: PgmqMessage<TPayload>,
    readCt: number,
    ctx: PgmqConsumerContext<TBatch>
  ): Promise<void> {
    logger.error(
      { msgId: message.msg_id, readCt, maxReadCount },
      `${label} pgmq message exceeded maxReadCount; acking poison message`
    )
    captureOnce(
      `pgmq:${label}:poison`,
      new Error(`${label} pgmq poison message ${message.msg_id} (read_ct=${readCt})`),
      { tags: { surface: 'pgmq', phase: 'poison', label } }
    )
    if (options.onPoison) {
      try {
        await options.onPoison(message.payload, message.msg_id, readCt, ctx)
      } catch (err) {
        logger.error({ err, msgId: message.msg_id }, `Error in ${label} onPoison handler`)
      }
    }
    await ackMessage(message.msg_id)
    metrics.messagesFailed++
    pgmqMessagesTotal.inc({ queue: label, status: 'failed' })
  }

  async function handleMessage(
    message: PgmqMessage<TPayload>,
    batchCache: Map<string, unknown>,
    batch: TBatch
  ): Promise<boolean> {
    const readCt = typeof message.read_ct === 'number' ? message.read_ct : 1
    const ctx: PgmqConsumerContext<TBatch> = { getClient, readCt, batchCache, batch }

    if (maxReadCount !== undefined && readCt > maxReadCount) {
      await dropPoison(message, readCt, ctx)
      return false
    }

    let ok = false
    try {
      ok = await options.processMessage(message.payload, message.msg_id, ctx)
    } catch (err) {
      logger.error({ err, msgId: message.msg_id }, `Unhandled error in ${label} processMessage`)
      ok = false
    }

    if (!ok) {
      if (maxReadCount !== undefined && readCt >= maxReadCount) {
        await dropPoison(message, readCt, ctx)
        return false
      }
      metrics.messagesFailed++
      pgmqMessagesTotal.inc({ queue: label, status: 'failed' })
      return false
    }

    // Handling succeeded; ack so pgmq stops redelivering. A failed ack only risks
    // redelivery, which downstream idempotency collapses.
    const acked = await ackMessage(message.msg_id)
    if (!acked) {
      logger.warn({ msgId: message.msg_id }, `Failed to ack ${label} message - may be reprocessed`)
    }

    metrics.messagesProcessed++
    metrics.lastMessageAt = new Date()
    pgmqMessagesTotal.inc({ queue: label, status: 'processed' })
    return true
  }

  async function pollQueue(): Promise<void> {
    if (isProcessing || isShuttingDown) return

    isProcessing = true
    metrics.lastPollAt = new Date()

    try {
      const messages = await readQueue()
      if (messages.length === 0) {
        metrics.consecutiveEmptyPolls++
        return
      }

      metrics.consecutiveEmptyPolls = 0
      logger.debug({ count: messages.length, concurrency }, `Processing ${label} queue batch`)

      const batchCache = new Map<string, unknown>()
      let batch = undefined as TBatch
      if (options.prepareBatch) {
        const prefetchable =
          maxReadCount !== undefined
            ? messages.filter(
                (msg) => (typeof msg.read_ct === 'number' ? msg.read_ct : 1) <= maxReadCount
              )
            : messages
        if (prefetchable.length > 0) {
          try {
            batch = await options.prepareBatch(prefetchable, { getClient, batchCache })
          } catch (err) {
            logger.warn({ err }, `${label} prepareBatch failed; falling back to per-message reads`)
          }
        }
      }

      let succeeded = 0
      let failed = 0

      await mapWithConcurrency(
        messages,
        concurrency,
        async (msg) => {
          const ok = await handleMessage(msg, batchCache, batch)
          if (ok) succeeded++
          else failed++
        },
        () => isShuttingDown
      )

      if (failed > 0) {
        logger.warn({ succeeded, failed }, `Some ${label} queue messages failed`)
      }
    } catch (err) {
      logger.error({ err }, `Error in ${label} queue poll cycle`)
      captureOnce(`pgmq:${label}:poll`, err, { tags: { surface: 'pgmq', phase: 'poll', label } })
    } finally {
      isProcessing = false
    }
  }

  return {
    start(): boolean {
      if (started) {
        logger.warn(`${label} queue consumer already running`)
        return false
      }
      if (!getClient()) {
        logger.error(`Cannot start ${label} queue consumer - Supabase not configured`)
        return false
      }

      logger.info(
        { pollInterval: pollIntervalMs, batchSize, visibilityTimeout, concurrency, maxReadCount },
        `Starting ${label} queue consumer (pgmq architecture)`
      )

      isShuttingDown = false
      started = true
      pgmqLastSuccessfulPoll.set({ queue: label }, Date.now() / 1000)
      runPollCycle()
      return true
    },

    async stop(): Promise<void> {
      isShuttingDown = true
      started = false
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }

      if (activePoll) {
        await activePoll
      }

      logger.info(
        { messagesProcessed: metrics.messagesProcessed, messagesFailed: metrics.messagesFailed },
        `${label} queue consumer stopped`
      )
    },

    pollOnce: () => pollQueue(),

    getHealth() {
      return {
        running: started && !isShuttingDown,
        metrics: { ...metrics }
      }
    }
  }
}
