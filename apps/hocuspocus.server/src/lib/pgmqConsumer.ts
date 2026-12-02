/**
 * Shared poll/ack/metrics/lifecycle for Supabase pgmq queues. Email and push
 * inject only their RPC names and per-message mapping; everything else is here.
 */

import { createHash } from 'node:crypto'

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Logger } from 'pino'

import { mapWithConcurrency } from './concurrency'
import { captureOnce } from './instrument'
import { pgmqLastSuccessfulPoll, pgmqMessagesTotal } from './metrics'
import { getServiceRoleClient } from './supabase'

/**
 * Deterministic id for payloads with no single business id (digests), so a pgmq
 * redelivery collapses to one job. '-' joins the prefix: BullMQ reserves ':'.
 */
export function deterministicJobId(prefix: string, ...fields: (string | undefined)[]): string {
  const digest = createHash('sha256').update(fields.join('|')).digest('hex').slice(0, 32)
  return `${prefix}-${digest}`
}

/**
 * Deduplicates concurrent and repeated async lookups within one pgmq poll batch.
 * Never poisons the cache on rejection so another message in the batch can retry.
 */
export function cachedInBatch<T>(
  batchCache: Map<string, unknown>,
  key: string,
  load: () => Promise<T>
): Promise<T> {
  const cached = batchCache.get(key)
  if (cached) return cached as Promise<T>

  const flight = load()
  flight.catch(() => {
    if (batchCache.get(key) === flight) batchCache.delete(key)
  })
  batchCache.set(key, flight)
  return flight
}

/** Per-batch cached check that a chat message exists and has not been soft-deleted. */
export function isMessageActive(
  client: SupabaseClient,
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

export interface PgmqConsumerOptions<TPayload> {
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
  /** Optional hook run before acking a poisoned message (e.g. settle Supabase rows). */
  onPoison?: (
    payload: TPayload,
    msgId: number,
    readCt: number,
    ctx: PgmqConsumerContext
  ) => Promise<void>
  /**
   * Map + handle one message. Returning true counts it processed; the consumer
   * owns the ack and metrics so handlers cannot drift on those.
   */
  processMessage: (payload: TPayload, msgId: number, ctx: PgmqConsumerContext) => Promise<boolean>
}

/** Helpers exposed to processMessage so handlers reuse the shared client and per-batch cache. */
export interface PgmqConsumerContext {
  getClient: () => SupabaseClient | null
  readCt: number
  /** Fresh per poll batch and discarded when the batch settles. */
  batchCache: Map<string, unknown>
}

export interface PgmqConsumer {
  start: () => boolean
  stop: () => Promise<void>
  getHealth: () => { running: boolean; metrics: PgmqConsumerMetrics }
}

export function createPgmqConsumer<TPayload>(options: PgmqConsumerOptions<TPayload>): PgmqConsumer {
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

  let supabase: SupabaseClient | null = null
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

  function getClient(): SupabaseClient | null {
    if (supabase) return supabase

    supabase = getServiceRoleClient()
    if (!supabase) {
      logger.warn(`Supabase not configured - ${label} pgmq consumer will not start`)
    }
    return supabase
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
    ctx: PgmqConsumerContext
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
    batchCache: Map<string, unknown>
  ): Promise<boolean> {
    const readCt = typeof message.read_ct === 'number' ? message.read_ct : 1
    const ctx: PgmqConsumerContext = { getClient, readCt, batchCache }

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
      let succeeded = 0
      let failed = 0

      await mapWithConcurrency(
        messages,
        concurrency,
        async (msg) => {
          const ok = await handleMessage(msg, batchCache)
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

    getHealth() {
      return {
        running: started && !isShuttingDown,
        metrics: { ...metrics }
      }
    }
  }
}
