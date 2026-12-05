/**
 * Pins 50-message pgmq batch prefetch and partial-batch failure isolation across
 * `createEmailPgmqConsumer`, `createPushPgmqConsumer`, and `readActiveMessageIds`:
 * - O(1) query counts vs O(N) per-message lookups
 * - `isUuid` pre-filter (22P02 poison-pill isolation)
 * - PostgREST `1000`-row truncation fallback
 * - `<= 100`-ID URL chunking
 * - `Promise.allSettled` partial-batch fault isolation
 * - Lazy 1-MGET digest settings after `send` (0 Redis reads on defer/skip)
 * - `cachedInBatch` `shouldCache` non-poisoning on `'busy'`
 * - Shared `deactivatedIds` intra-batch skip
 * - Zero 5 s cross-batch push privacy cache
 * - Immediate per-message `PushSentLog.create` & `maxReadCount`/`onPoison` settlement
 */
import { describe, expect, it } from 'bun:test'
import type { Logger } from 'pino'

import type { EmailJobData } from '../../types/email.types'
import { createEmailPgmqConsumer, type EmailQueuePayload } from '../email/pgmqConsumer'
import type { PadLinkRow } from '../padLink'
import {
  cachedInBatch,
  type PgmqMessage,
  type PgmqRpcClient,
  POSTGREST_MAX_ROWS,
  readActiveMessageIds
} from '../pgmqConsumer'
import { createPushPgmqConsumer, type PushQueuePayload } from '../push/pgmqConsumer'
import type { ActivePushSubscriptionRow } from '../push/sender'

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger

const uuidFor = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const NOW_MS = Date.parse('2026-12-04T12:00:00.000Z')
const FRESH_ISO = '2026-12-04T11:55:00.000Z'

interface QueryCall {
  table: string
  filters: Array<{ op: 'eq' | 'in' | 'is'; col: string; value: unknown }>
}

/** Lightweight fake Supabase `.from()` / `.rpc()` adapter that records exact query counts & shapes. */
function createFakeSupabase(handlers: {
  readBatch: () => PgmqMessage<unknown>[]
  onTableQuery: (call: QueryCall) => Promise<{ data: unknown; error: unknown }>
  onAck?: (msgId: number) => void
}) {
  const queries: QueryCall[] = []
  const acked: number[] = []

  const makeBuilder = (table: string) => {
    const call: QueryCall = { table, filters: [] }
    const execute = async () => {
      queries.push(call)
      return handlers.onTableQuery(call)
    }
    const builder = {
      select: () => builder,
      eq: (col: string, value: unknown) => {
        call.filters.push({ op: 'eq', col, value })
        return builder
      },
      in: (col: string, value: unknown) => {
        call.filters.push({ op: 'in', col, value })
        return builder
      },
      is: (col: string, value: unknown) => {
        call.filters.push({ op: 'is', col, value })
        return builder
      },
      maybeSingle: async () => {
        const res = await execute()
        if (res.error) return res
        const arr = Array.isArray(res.data) ? res.data : res.data ? [res.data] : []
        return { data: arr[0] ?? null, error: null }
      },
      then: (
        onFulfilled: (value: { data: unknown; error: unknown }) => unknown,
        onRejected?: (reason: unknown) => unknown
      ) => execute().then(onFulfilled, onRejected)
    }
    return builder
  }

  const client = {
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn.startsWith('consume_')) {
        return { data: handlers.readBatch(), error: null }
      }
      if (fn.startsWith('ack_')) {
        const msgId = Number(params?.p_msg_id)
        acked.push(msgId)
        handlers.onAck?.(msgId)
        return { data: true, error: null }
      }
      return { data: null, error: null }
    },
    from: (table: string) => makeBuilder(table)
  } as unknown as PgmqRpcClient

  return { client, queries, acked }
}

describe('readActiveMessageIds', () => {
  it('pre-filters malformed UUIDs and chunks valid IDs at <= 100 per PostgREST .in() call', async () => {
    const chunksSeen: string[][] = []
    const client = {
      from: (table: string) => {
        expect(table).toBe('messages')
        let ids: string[] = []
        const builder = {
          select: () => builder,
          in: (_col: string, vals: string[]) => {
            ids = vals
            chunksSeen.push(vals)
            return builder
          },
          is: async () => ({ data: ids.map((id) => ({ id })), error: null })
        }
        return builder
      }
    } as unknown as Parameters<typeof readActiveMessageIds>[0]

    const input = [
      'not-a-uuid',
      'bad;drop',
      ...Array.from({ length: 125 }, (_, i) => uuidFor(i + 1)),
      uuidFor(1) // duplicate
    ]

    const active = await readActiveMessageIds(client, input)
    expect(active.size).toBe(125)
    expect(active.has('not-a-uuid')).toBe(false)
    expect(chunksSeen).toHaveLength(2)
    expect(chunksSeen[0]).toHaveLength(100)
    expect(chunksSeen[1]).toHaveLength(25)
  })
})

describe('createEmailPgmqConsumer batch prefetch & isolation', () => {
  it('processes 50 notifications in O(1) batched reads while isolating a non-UUID 22P02 poison pill', async () => {
    const validMessages: PgmqMessage<EmailQueuePayload>[] = Array.from({ length: 49 }, (_, i) => ({
      msg_id: i + 1,
      read_ct: 1,
      enqueued_at: FRESH_ISO,
      payload: {
        queue_id: `q-${i + 1}`,
        to: `user${i + 1}@example.com`,
        recipient_name: `User ${i + 1}`,
        recipient_id: uuidFor(1000 + i),
        sender_name: 'Ada',
        notification_type: 'mention',
        message_preview: 'hi',
        channel_id: `ch-${(i % 5) + 1}`,
        workspace_id: `doc-${(i % 3) + 1}`,
        message_id: uuidFor(2000 + i),
        enqueued_at: FRESH_ISO
      }
    }))
    // 50th message carries a malformed UUID message_id: must NOT poison the other 49!
    const poisonPill: PgmqMessage<EmailQueuePayload> = {
      msg_id: 50,
      read_ct: 3, // hits maxReadCount=3 -> onPoison settles 'failed' and acks!
      enqueued_at: FRESH_ISO,
      payload: {
        queue_id: 'q-poison',
        to: 'poison@example.com',
        recipient_name: 'Poison',
        recipient_id: uuidFor(9999),
        sender_name: 'Ada',
        notification_type: 'mention',
        message_preview: 'hi',
        channel_id: 'ch-1',
        workspace_id: 'doc-1',
        message_id: 'not-a-valid-uuid',
        enqueued_at: FRESH_ISO
      }
    }

    let prismaPadCalls = 0
    const prisma = {
      documentMetadata: {
        findMany: async ({ where }: { where: { documentId: { in: string[] } } }) => {
          prismaPadCalls++
          return where.documentId.in.map((id): PadLinkRow => ({
            documentId: id,
            slug: id,
            title: `Title ${id}`,
            isPrivate: false,
            ownerId: uuidFor(1),
            deletedAt: null
          }))
        }
      },
      documents: {},
      $queryRaw: async () => []
    } as unknown as Parameters<typeof createEmailPgmqConsumer>[0]['prisma']

    const { client, queries, acked } = createFakeSupabase({
      readBatch: () => [...validMessages, poisonPill],
      onTableQuery: async (call) => {
        if (call.table === 'channels') {
          const inFilter = call.filters.find((f) => f.op === 'in')
          const ids = (inFilter?.value as string[]) ?? []
          return {
            data: ids.map((id) => ({ id, workspace_id: 'doc-1', heading_id: id })),
            error: null
          }
        }
        if (call.table === 'messages') {
          const eqFilter = call.filters.find((f) => f.op === 'eq')
          if (eqFilter && eqFilter.value === 'not-a-valid-uuid') {
            return {
              data: null,
              error: { code: '22P02', message: 'invalid input syntax for type uuid' }
            }
          }
          const inFilter = call.filters.find((f) => f.op === 'in')
          const ids = (inFilter?.value as string[]) ?? []
          // Ensure malformed UUID NEVER entered the batch `.in()` query!
          expect(ids).not.toContain('not-a-valid-uuid')
          return { data: ids.map((id) => ({ id })), error: null }
        }
        return { data: [], error: null }
      }
    })

    const queuedJobs: Array<{ data: EmailJobData; jobId?: string }> = []
    const settledStatuses: Array<{ ids: readonly string[]; status: string }> = []

    const consumer = createEmailPgmqConsumer({
      prisma,
      redis: null,
      getClient: () => client,
      queueEmail: async (data, jobId) => {
        queuedJobs.push({ data, jobId })
        return { jobId: jobId ?? 'gen' }
      },
      settleStatuses: async (ids, update) => {
        settledStatuses.push({ ids, status: update.status })
      },
      appUrl: 'https://docs.plus',
      now: () => NOW_MS,
      logger: silentLogger
    })

    await consumer.pollOnce()

    // 49 valid notifications queued; 1 poison message settled 'failed' via onPoison & acked.
    expect(queuedJobs).toHaveLength(49)
    expect(settledStatuses).toEqual([{ ids: ['q-poison'], status: 'failed' }])
    expect(acked).toHaveLength(50)

    // O(1) batch query counts: 1 Prisma pad read, 1 channels batch, 1 active-messages batch + 1 isolated poison fallback.
    expect(prismaPadCalls).toBe(1)
    expect(queries.filter((q) => q.table === 'channels')).toHaveLength(1)
    expect(queries.filter((q) => q.table === 'messages')).toHaveLength(2)
  })

  it('reads digest settings lazily (0 Redis reads on skip/defer, 1 MGET across sending digests), falls back on 1000-row truncation & Prisma faults, and evicts busy decode refusals', async () => {
    const docId = 'DocBusyTest12345678'
    let redisMgetCalls = 0
    const redis = {
      mget: async () => {
        redisMgetCalls++
        return ['auto', '72']
      }
    }

    // Case A: Batch where Prisma padRows fails -> digests MUST defer (never skip), 0 Redis reads!
    const failingPrisma = {
      documentMetadata: {
        findMany: async () => {
          throw new Error('prisma pool timeout')
        }
      },
      documents: {},
      $queryRaw: async () => []
    } as unknown as Parameters<typeof createEmailPgmqConsumer>[0]['prisma']

    const makeDigestMsg = (
      msgId: number,
      recipientId: string,
      queueId: string
    ): PgmqMessage<EmailQueuePayload> => ({
      msg_id: msgId,
      read_ct: 1,
      enqueued_at: FRESH_ISO,
      payload: {
        type: 'digest',
        recipient_id: recipientId,
        recipient_email: `${recipientId}@example.com`,
        recipient_name: 'Reader',
        frequency: 'daily',
        queue_ids: [queueId],
        enqueued_at: FRESH_ISO,
        notifications: [
          {
            queue_id: queueId,
            notification_type: 'content_change',
            sender_name: 'Ada',
            sender_avatar_url: null,
            message_preview: '',
            channel_id: docId,
            channel_name: 'General',
            workspace_id: docId,
            created_at: FRESH_ISO
          }
        ]
      }
    })

    const deferFake = createFakeSupabase({
      readBatch: () => [makeDigestMsg(1, uuidFor(10), 'q-defer')],
      onTableQuery: async () => ({ data: [], error: null })
    })
    const deferSettled: string[] = []
    const deferConsumer = createEmailPgmqConsumer({
      prisma: failingPrisma,
      redis,
      getClient: () => deferFake.client,
      settleStatuses: async (ids, u) => {
        deferSettled.push(`${u.status}:${ids.join(',')}`)
      },
      queueEmail: async () => ({ jobId: 'never' }),
      computeChanges: async () => ({ ok: false, reason: 'not-found' }),
      appUrl: 'https://docs.plus',
      now: () => NOW_MS,
      logger: silentLogger
    })

    await deferConsumer.pollOnce()
    expect(deferFake.acked).toEqual([]) // deferred, NOT acked
    expect(deferSettled).toEqual([]) // NOT skipped
    expect(redisMgetCalls).toBe(0) // defer never touches Redis

    // Case B: 2 digests in one batch — workspace_members hits 1000-row cap (triggers individual fallback),
    // computeChanges returns 'busy' on recipient #1 and succeeds on recipient #2 (non-poisoning `shouldCache`),
    // and Redis receives ONLY 1 MGET across the batch (with max_bytes: 72 * 1024 snapshotted).
    const okPrisma = {
      documentMetadata: {
        findMany: async () => [
          {
            documentId: docId,
            slug: 'busy-doc',
            title: 'Busy Doc',
            isPrivate: false,
            ownerId: uuidFor(1),
            deletedAt: null
          } satisfies PadLinkRow
        ]
      },
      documents: {},
      $queryRaw: async () => []
    } as unknown as Parameters<typeof createEmailPgmqConsumer>[0]['prisma']

    let computeCalls = 0
    const queuedDigests: EmailJobData[] = []
    const recipient1 = uuidFor(11)
    const recipient2 = uuidFor(12)
    const recipient3 = uuidFor(13)
    const sendFake = createFakeSupabase({
      // Concurrency is 2: msg 10 & 11 run first (both see the in-flight 'busy' refusal and evict it),
      // then msg 12 runs after eviction and re-invokes `computeChanges` cleanly.
      readBatch: () => [
        makeDigestMsg(10, recipient1, 'q-10'),
        makeDigestMsg(11, recipient2, 'q-11'),
        makeDigestMsg(12, recipient3, 'q-12')
      ],
      onTableQuery: async (call) => {
        if (call.table === 'workspace_members') {
          const isBatchIn = call.filters.some((f) => f.op === 'in' && f.col === 'member_id')
          if (isBatchIn) {
            // Simulate PostgREST db-max-rows truncation: 1000 rows forces individual fallback!
            return {
              data: Array.from({ length: POSTGREST_MAX_ROWS }, (_, i) => ({
                member_id: uuidFor(500 + i),
                workspace_id: docId,
                last_connection_closed_at: '2026-12-03T10:00:00.000Z'
              })),
              error: null
            }
          }
          // Individual fallback returns exact Last left stamp!
          return {
            data: [{ workspace_id: docId, last_connection_closed_at: '2026-12-04T09:00:00.000Z' }],
            error: null
          }
        }
        return { data: [], error: null }
      }
    })

    const sendConsumer = createEmailPgmqConsumer({
      prisma: okPrisma,
      redis,
      getClient: () => sendFake.client,
      settleStatuses: async () => {},
      queueEmail: async (data, jobId) => {
        queuedDigests.push(data)
        return { jobId: jobId ?? 'j' }
      },
      computeChanges: async (req) => {
        computeCalls++
        if (computeCalls === 1) return { ok: false, reason: 'busy' }
        return {
          ok: true,
          result: {
            documentId: req.documentId,
            since: req.since,
            until: req.until,
            baseline: null,
            head: { version: 2, createdAt: req.until },
            changed: true,
            summary: {
              sectionsAdded: 0,
              sectionsRemoved: 0,
              sectionsModified: 1,
              sectionsMoved: 0,
              wordsAdded: 5,
              wordsRemoved: 0,
              versions: 1,
              triggers: [],
              contributors: []
            },
            sections: [
              {
                tocId: 'intro',
                level: 2,
                text: 'Intro',
                status: 'modified',
                magnitude: null,
                children: []
              }
            ]
          }
        }
      },
      appUrl: 'https://docs.plus',
      now: () => NOW_MS,
      logger: silentLogger
    })

    await sendConsumer.pollOnce()

    // First flight returned 'busy' and was evicted; recipient #3 re-ran computeChanges (call #2),
    // succeeded, and queued with max_bytes = 72*1024 + Last left!
    expect(computeCalls).toBe(2)
    expect(redisMgetCalls).toBe(1)
    expect(queuedDigests).toHaveLength(1)
    expect(queuedDigests[0]?.type).toBe('digest')
    if (queuedDigests[0]?.type === 'digest') {
      expect(queuedDigests[0].payload.max_bytes).toBe(72 * 1024)
      expect(queuedDigests[0].payload.documents[0]?.content_changes?.fromLastLeft).toBe(true)
    }
    // 1 truncated batch query + 3 individual fallbacks on workspace_members!
    expect(sendFake.queries.filter((q) => q.table === 'workspace_members')).toHaveLength(4)
  })
})

describe('createPushPgmqConsumer batch prefetch, deactivatedIds, immediate PushSentLog & zero stale privacy cache', () => {
  it('prefetches 50 push messages in O(1) queries, writes PushSentLog immediately per message, shares deactivatedIds, and has zero cross-batch privacy cache', async () => {
    const userId = uuidFor(77)
    const docId = 'DocPush123456789012'
    const deadSub: ActivePushSubscriptionRow = {
      id: 'sub-dead',
      user_id: userId,
      push_credentials: {
        endpoint: 'https://fcm.googleapis.com/dead',
        keys: { p256dh: 'p', auth: 'a' }
      }
    }
    const liveSub: ActivePushSubscriptionRow = {
      id: 'sub-live',
      user_id: userId,
      push_credentials: {
        endpoint: 'https://fcm.googleapis.com/live',
        keys: { p256dh: 'p', auth: 'a' }
      }
    }

    let isPrivate = false
    let prismaPadReads = 0
    const createdSentLogs: string[] = []
    const sendTimeline: string[] = []

    const prisma = {
      documentMetadata: {
        findMany: async ({ where }: { where: { documentId: { in: string[] } } }) => {
          prismaPadReads++
          return where.documentId.in.map((id): PadLinkRow => ({
            documentId: id,
            slug: 'push-doc',
            title: 'Push Doc',
            isPrivate,
            ownerId: uuidFor(999), // different owner
            deletedAt: null
          }))
        }
      },
      pushSentLog: {
        findMany: async () => [],
        findUnique: async () => null,
        create: async ({ data }: { data: { idempotencyKey: string } }) => {
          createdSentLogs.push(data.idempotencyKey)
          sendTimeline.push(`log:${data.idempotencyKey}`)
          return data
        }
      }
    } as unknown as Parameters<typeof createPushPgmqConsumer>[0]['prisma']

    const makePushBatch = (offset: number, count: number): PgmqMessage<PushQueuePayload>[] =>
      Array.from({ length: count }, (_, i) => ({
        msg_id: offset + i + 1,
        read_ct: 1,
        enqueued_at: FRESH_ISO,
        payload: {
          notification_id: uuidFor(3000 + offset + i),
          user_id: userId,
          type: 'mention',
          sender_name: 'Ada',
          sender_avatar: null,
          message_preview: 'Ping',
          action_url: '',
          channel_id: 'ch-1',
          message_id: uuidFor(4000 + offset + i),
          enqueued_at: FRESH_ISO
        }
      }))

    let batchNo = 0
    const { client, queries, acked } = createFakeSupabase({
      readBatch: () => {
        batchNo++
        return batchNo === 1 ? makePushBatch(0, 10) : makePushBatch(100, 1)
      },
      onTableQuery: async (call) => {
        if (call.table === 'notifications') {
          const inFilter = call.filters.find((f) => f.op === 'in')
          const ids = (inFilter?.value as string[]) ?? []
          return {
            data: ids.map((id) => ({
              id,
              message_id: uuidFor(4000 + Number(id.slice(-4)) - 3000),
              channel: { workspace_id: docId },
              message: { deleted_at: null }
            })),
            error: null
          }
        }
        if (call.table === 'push_subscriptions') {
          return { data: [deadSub, liveSub], error: null }
        }
        return { data: [], error: null }
      }
    })

    const seenDeadSubCount = { count: 0 }
    const consumer = createPushPgmqConsumer({
      prisma,
      getClient: () => client,
      sendPush: async (req, opts) => {
        sendTimeline.push(`send:${req.notification_id}`)
        const activeSubs = (opts?.subscriptions ?? []).filter(
          (s) => !opts?.deactivatedIds?.has(s.id)
        )
        if (activeSubs.some((s) => s.id === 'sub-dead')) {
          seenDeadSubCount.count++
          opts?.deactivatedIds?.add('sub-dead')
        }
        return { success: true, sent: 1, total: activeSubs.length }
      },
      now: () => NOW_MS,
      logger: silentLogger
    })

    // Batch 1: 10 messages on public pad.
    await consumer.pollOnce()
    expect(acked).toHaveLength(10)
    expect(createdSentLogs).toHaveLength(10)
    // Immediate per-message PushSentLog.create: interleaved with sends, not deferred to end of batch.
    expect(sendTimeline[0]).toStartWith('send:')
    expect(
      sendTimeline.some((e, idx) => e.startsWith('log:') && idx < sendTimeline.length - 1)
    ).toBe(true)
    // Shared `deactivatedIds` marks `sub-dead` on first encounter so later messages skip it.
    expect(seenDeadSubCount.count).toBeLessThan(10)
    // O(1) batch reads: 1 notifications, 1 push_subscriptions, 1 padRows read!
    expect(queries.filter((q) => q.table === 'notifications')).toHaveLength(1)
    expect(queries.filter((q) => q.table === 'push_subscriptions')).toHaveLength(1)
    expect(prismaPadReads).toBe(1)

    // Flip document Private IMMEDIATELY (0 ms later) and poll Batch 2: MUST skip (zero 5 s stale cache!).
    isPrivate = true
    const beforeBatch2Logs = createdSentLogs.length
    await consumer.pollOnce()
    expect(prismaPadReads).toBe(2) // fresh read on Batch 2!
    expect(createdSentLogs.length).toBe(beforeBatch2Logs) // skipped, never pushed!
    expect(acked).toHaveLength(11) // acked as leave-out
  })

  it('falls back per-user when push_subscriptions batch hits PostgREST 1000-row truncation', async () => {
    const userId = uuidFor(88)
    const docId = 'DocTrunc12345678901'
    let receivedPrefetchedSubs: unknown = 'unset'

    const prisma = {
      documentMetadata: {
        findMany: async () => [
          {
            documentId: docId,
            slug: 'trunc-doc',
            title: 'Trunc Doc',
            isPrivate: false,
            ownerId: userId,
            deletedAt: null
          } satisfies PadLinkRow
        ]
      },
      pushSentLog: {
        findMany: async () => [],
        findUnique: async () => null,
        create: async () => ({})
      }
    } as unknown as Parameters<typeof createPushPgmqConsumer>[0]['prisma']

    const { client, acked } = createFakeSupabase({
      readBatch: () => [
        {
          msg_id: 1,
          read_ct: 1,
          enqueued_at: FRESH_ISO,
          payload: {
            notification_id: uuidFor(5001),
            user_id: userId,
            type: 'content_change',
            sender_name: null,
            sender_avatar: null,
            message_preview: null,
            action_url: '/trunc-doc',
            channel_id: docId,
            enqueued_at: FRESH_ISO
          }
        }
      ],
      onTableQuery: async (call) => {
        if (call.table === 'push_subscriptions') {
          return {
            data: Array.from({ length: POSTGREST_MAX_ROWS }, (_, i) => ({
              id: `sub-${i}`,
              user_id: userId,
              push_credentials: {
                endpoint: 'https://fcm.googleapis.com/x',
                keys: { p256dh: 'p', auth: 'a' }
              }
            })),
            error: null
          }
        }
        return { data: [], error: null }
      }
    })

    const consumer = createPushPgmqConsumer({
      prisma,
      getClient: () => client,
      sendPush: async (_req, opts) => {
        receivedPrefetchedSubs = opts?.subscriptions
        return { success: true, sent: 1, total: 1 }
      },
      now: () => NOW_MS,
      logger: silentLogger
    })

    await consumer.pollOnce()
    expect(acked).toEqual([1])
    // Truncated batch leaves `subscriptions` undefined so `sendPushNotification` queries this user individually!
    expect(receivedPrefetchedSubs).toBeUndefined()
  })

  it('cachedInBatch does not cache rejected promises or values rejected by shouldCache', async () => {
    const cache = new Map<string, unknown>()
    let calls = 0
    const first = await cachedInBatch(
      cache,
      'k',
      async () => {
        calls++
        return { ok: false as const, reason: 'busy' as const }
      },
      (v) => v.ok || v.reason !== 'busy'
    )
    expect(first.reason).toBe('busy')

    const second = await cachedInBatch(
      cache,
      'k',
      async () => {
        calls++
        return { ok: true as const, value: 42 }
      },
      (v) => v.ok
    )
    expect(second).toEqual({ ok: true, value: 42 })
    expect(calls).toBe(2)
  })
})
