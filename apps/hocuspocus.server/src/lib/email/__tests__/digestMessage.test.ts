import { buildDigestEmail, countDigestItems, fitDigestDocuments } from '@docs.plus/email-templates'
import { describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import { createMemoryRedis } from '../../../../tests/helpers/memory-redis'
import type { ComputeOutcome, SectionNode } from '../../../modules/document-changes'
import type { DigestDocument, DigestEmailRequest, EmailJobData } from '../../../types/email.types'
import { type PadLinkRow } from '../../padLink'
import type { ProfileLite } from '../../profiles'
import {
  DEFAULT_DIGEST_MAX_KB,
  deliverDigest,
  type DigestDeliveryInput,
  type DigestDeliveryPorts,
  type DigestQueueStatusUpdate,
  gateDigestAtSendTime,
  readDigestSettings,
  writeDigestSettings
} from '../digest'
import {
  type DigestGrouping,
  type DigestRawNotification,
  reconcileDigestSendRows
} from '../digestModel'
import { deterministicJobId } from '../queue'

const OWNER = 'owner-uuid'
const STRANGER = 'stranger-uuid'
const APP = 'https://docs.plus'
const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-09-04T00:00:00.000Z')

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
} as unknown as Logger

const row = (over: Partial<PadLinkRow> = {}): PadLinkRow => ({
  documentId: 'Doc1',
  title: 'Quarterly plan',
  slug: 'quarterly-plan',
  isPrivate: false,
  ownerId: OWNER,
  deletedAt: null,
  ...over
})

// The SQL sends `workspace_slug`, the lowercased id. It must never reach a link.
const chat = (over: Partial<DigestRawNotification> = {}): DigestRawNotification =>
  ({
    notification_type: 'message',
    sender_name: 'Ada',
    sender_avatar_url: null,
    message_preview: 'hello',
    channel_id: 'ch1',
    channel_name: 'General',
    workspace_id: 'Doc1',
    workspace_slug: 'doc1',
    created_at: '2026-09-03T10:00:00.000Z',
    ...over
  }) as DigestRawNotification

const carrier = (
  documentId: string,
  over: Partial<DigestRawNotification> = {}
): DigestRawNotification =>
  chat({
    notification_type: 'content_change',
    channel_id: documentId,
    workspace_id: documentId,
    ...over
  })

const section = (over: Partial<SectionNode> & { text: string }): SectionNode => ({
  tocId: null,
  level: 1,
  status: 'modified',
  magnitude: null,
  children: [],
  ...over
})

const changesResult = (
  over: {
    documentId?: string
    changed?: boolean
    sections?: SectionNode[]
    contributors?: ProfileLite[]
  } = {}
): ComputeOutcome => ({
  ok: true,
  result: {
    documentId: over.documentId ?? 'Doc1',
    since: new Date('2026-09-03T00:00:00.000Z'),
    until: NOW,
    baseline: null,
    head: { version: 2, createdAt: NOW },
    changed: over.changed ?? true,
    summary: {
      sectionsAdded: 0,
      sectionsRemoved: 0,
      sectionsModified: 1,
      sectionsMoved: 0,
      wordsAdded: 3,
      wordsRemoved: 0,
      versions: 1,
      triggers: [],
      contributors: over.contributors ?? []
    },
    sections: over.sections ?? [section({ text: 'Intro', tocId: 'intro' })]
  }
})

/** In-memory adapter satisfying `DigestDeliveryPorts` so tests exercise the single Change digest seam. */
function createMemoryDigestHarness(
  options: {
    rows?: PadLinkRow[]
    lastVisits?: Map<string, Date | null>
    grouping?: DigestGrouping
    maxKb?: number
    retentionDays?: number
    nowMs?: number
    computeChanges?: DigestDeliveryPorts['computeChanges']
    readPadRows?: DigestDeliveryPorts['readPadRows']
    readLastVisits?: DigestDeliveryPorts['readLastVisits']
    enqueueMail?: DigestDeliveryPorts['enqueueMail']
  } = {}
) {
  const enqueued: Array<{ data: EmailJobData; jobId: string }> = []
  const settled: Array<{ queueIds: readonly string[]; update: DigestQueueStatusUpdate }> = []
  let settingsReads = 0

  const ports: DigestDeliveryPorts = {
    readPadRows:
      options.readPadRows ??
      (async (ids) => (options.rows ?? []).filter((r) => ids.includes(r.documentId))),
    readLastVisits:
      options.readLastVisits ?? (async () => options.lastVisits ?? new Map<string, Date | null>()),
    computeChanges:
      options.computeChanges ?? (async ({ documentId }) => changesResult({ documentId })),
    readSettings: async () => {
      settingsReads++
      return {
        grouping: options.grouping ?? 'auto',
        maxKb: options.maxKb ?? DEFAULT_DIGEST_MAX_KB
      }
    },
    buildJobId: (...fields) => deterministicJobId('digest', ...fields),
    enqueueMail:
      options.enqueueMail ??
      (async (data, jobId) => {
        enqueued.push({ data, jobId })
      }),
    settleStatuses: async (queueIds, update) => {
      settled.push({ queueIds, update })
    },
    appUrl: APP,
    retentionDays: options.retentionDays ?? 30,
    now: () => options.nowMs ?? NOW.getTime(),
    logger: silentLogger
  }

  const run = (input: Partial<DigestDeliveryInput> = {}) =>
    deliverDigest(
      {
        recipientId: STRANGER,
        recipientEmail: 'reader@docs.plus',
        recipientName: 'Reader',
        frequency: 'daily',
        enqueuedAt: NOW.toISOString(),
        queueIds: [],
        notifications: [],
        allowDefer: true,
        ...input
      },
      ports
    )

  const queuedPayloads = (): DigestEmailRequest[] =>
    enqueued.map((entry) => {
      if (entry.data.type !== 'digest') throw new Error(`expected digest, got ${entry.data.type}`)
      return entry.data.payload
    })

  return {
    run,
    enqueued,
    queuedPayloads,
    settled,
    getSettingsReads: () => settingsReads
  }
}

describe('deliverDigest visibility gate, links, and leave-out', () => {
  test('delivers public docs with pad slug links (never workspace_slug) and filters private/trashed/ownerless docs', async () => {
    const publicHarness = createMemoryDigestHarness({ rows: [row()] })
    const res = await publicHarness.run({ notifications: [chat()] })
    expect(res).toEqual({ status: 'queued', grouping: 'auto', mails: 1, skipped: 0, failed: 0 })
    const [doc] = publicHarness.queuedPayloads()[0]!.documents
    expect(doc!.name).toBe('Quarterly plan')
    expect(doc!.url).toBe('https://docs.plus/quarterly-plan')
    expect(doc!.channels[0]!.url).toBe('https://docs.plus/quarterly-plan?chatroom=ch1')
    expect(doc!.channels[0]!.notifications[0]!.action_url).toBe(
      'https://docs.plus/quarterly-plan?chatroom=ch1'
    )

    // Private reaches owner, never stranger, and never ownerless.
    const ownerHarness = createMemoryDigestHarness({ rows: [row({ isPrivate: true })] })
    expect((await ownerHarness.run({ recipientId: OWNER, notifications: [chat()] })).status).toBe(
      'queued'
    )

    const strangerPrivate = createMemoryDigestHarness({ rows: [row({ isPrivate: true })] })
    expect(
      await strangerPrivate.run({
        recipientId: STRANGER,
        queueIds: ['q-priv'],
        notifications: [chat()]
      })
    ).toEqual({ status: 'skipped', reason: 'empty' })
    expect(strangerPrivate.settled).toEqual([
      { queueIds: ['q-priv'], update: { status: 'skipped', error_message: 'No digest content' } }
    ])
    expect(strangerPrivate.getSettingsReads()).toBe(0)

    const ownerlessPrivate = createMemoryDigestHarness({
      rows: [row({ isPrivate: true, ownerId: null })]
    })
    expect(
      (await ownerlessPrivate.run({ recipientId: OWNER, notifications: [chat()] })).status
    ).toBe('skipped')

    // Trashed doc reaches nobody (owner included).
    const trashedHarness = createMemoryDigestHarness({
      rows: [row({ deletedAt: new Date('2026-09-01T00:00:00.000Z') })]
    })
    expect(
      (await trashedHarness.run({ recipientId: OWNER, notifications: [chat(), carrier('Doc1')] }))
        .status
    ).toBe('skipped')

    // Missing metadata row leaves out and skips.
    const missingHarness = createMemoryDigestHarness({ rows: [] })
    expect((await missingHarness.run({ notifications: [chat()] })).status).toBe('skipped')

    // One refused row does not cost surviving sibling documents.
    const mixedHarness = createMemoryDigestHarness({
      rows: [row({ isPrivate: true }), row({ documentId: 'Doc2', slug: 'notes', title: 'Notes' })]
    })
    await mixedHarness.run({
      notifications: [chat(), carrier('Doc1'), chat({ workspace_id: 'Doc2', channel_id: 'ch2' })]
    })
    expect(mixedHarness.queuedPayloads()[0]!.documents.map((d) => d.workspace_id)).toEqual(['Doc2'])
  })

  test('skips missing recipient email/id and settles rows skipped without reading settings', async () => {
    const harness = createMemoryDigestHarness({ rows: [row()] })
    const outcome = await harness.run({
      recipientEmail: undefined,
      queueIds: ['q-1'],
      notifications: [chat({ queue_id: 'q-1' })]
    })
    expect(outcome).toEqual({ status: 'skipped', reason: 'missing-recipient' })
    expect(harness.settled).toEqual([
      {
        queueIds: ['q-1'],
        update: { status: 'skipped', error_message: 'Missing recipient email or id' }
      }
    ])
    expect(harness.getSettingsReads()).toBe(0)
  })

  test('defers ahead of the empty check when readPadRows fails (0 Redis settings reads, 0 settlements)', async () => {
    const harness = createMemoryDigestHarness({
      readPadRows: async () => {
        throw new Error('prisma pool timeout')
      }
    })
    const outcome = await harness.run({
      queueIds: ['q-1'],
      notifications: [chat({ queue_id: 'q-1' }), carrier('Doc1')]
    })
    expect(outcome).toEqual({ status: 'deferred', reason: 'metadata-read-failed' })
    expect(harness.enqueued).toHaveLength(0)
    expect(harness.settled).toHaveLength(0)
    expect(harness.getSettingsReads()).toBe(0)
  })
})

describe('deliverDigest email_queue ID partitioning and settlement', () => {
  const rows = [
    row(),
    row({ documentId: 'Doc2', slug: 'notes', title: 'Notes' }),
    row({ documentId: 'Doc3', slug: 'empty', title: 'Empty' }),
    row({ documentId: 'Secret', slug: 'secret', isPrivate: true })
  ]
  const notifications: DigestRawNotification[] = [
    chat({ queue_id: 'q1' }),
    chat({ queue_id: 'q2', workspace_id: 'Doc2', channel_id: 'ch2' }),
    carrier('Doc3', { queue_id: 'q3' }),
    chat({ queue_id: 'q4', workspace_id: 'Secret', channel_id: 'ch4' }),
    // The channel row is gone, so the chat maps to no document.
    chat({ queue_id: 'q5', workspace_id: null, channel_id: 'gone' })
  ]

  test('each mail settles its own rows and leftovers (unchanged, private, orphan, SQL-dropped) settle skipped', async () => {
    const harness = createMemoryDigestHarness({
      rows,
      grouping: 'document',
      computeChanges: async ({ documentId }) =>
        changesResult({ documentId, changed: documentId !== 'Doc3' })
    })
    // q6 is a row whose notification the SQL join dropped.
    const outcome = await harness.run({
      queueIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
      notifications
    })
    expect(outcome).toEqual({
      status: 'queued',
      grouping: 'document',
      mails: 2,
      skipped: 4,
      failed: 0
    })
    expect(harness.queuedPayloads().map((p) => p.queue_ids)).toEqual([['q1'], ['q2']])
    expect(harness.queuedPayloads().map((p) => p.queue_ids_by_doc)).toEqual([
      { Doc1: ['q1'] },
      { Doc2: ['q2'] }
    ])
    expect(harness.settled).toEqual([
      {
        queueIds: ['q3', 'q4', 'q5', 'q6'],
        update: { status: 'skipped', error_message: 'Not in any digest mail' }
      }
    ])
  })

  test('legacy message without per-notification queue_ids keeps every id on every mail with 0 leftovers', async () => {
    const legacyNotifications = notifications.map(({ queue_id: _q, ...n }) => n)
    const all = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6']
    const harness = createMemoryDigestHarness({
      rows,
      grouping: 'document',
      computeChanges: async ({ documentId }) =>
        changesResult({ documentId, changed: documentId !== 'Doc3' })
    })
    const outcome = await harness.run({ queueIds: all, notifications: legacyNotifications })
    expect(outcome).toEqual({
      status: 'queued',
      grouping: 'document',
      mails: 2,
      skipped: 0,
      failed: 0
    })
    expect(harness.queuedPayloads().map((p) => p.queue_ids)).toEqual([all, all])
    expect(harness.queuedPayloads().every((p) => p.queue_ids_by_doc === undefined)).toBe(true)
    expect(harness.settled).toEqual([])
  })

  test('leaves leftover rows unsettled (processing) if enqueueMail throws', async () => {
    const harness = createMemoryDigestHarness({
      rows,
      grouping: 'document',
      enqueueMail: async () => {
        throw new Error('redis down')
      }
    })
    const outcome = await harness.run({
      queueIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
      notifications
    })
    expect(outcome).toEqual({ status: 'deferred', reason: 'error' })
    expect(harness.settled).toEqual([])
  })
})

describe('deliverDigest adaptive auto grouping and deterministic job IDs', () => {
  const threeRows = [
    row({ documentId: 'Doc1', slug: 'doc1', title: 'Doc 1' }),
    row({ documentId: 'Doc2', slug: 'doc2', title: 'Doc 2' }),
    row({ documentId: 'Doc3', slug: 'doc3', title: 'Doc 3' })
  ]
  const noticeFor = (docId: string, qid: string) =>
    chat({ workspace_id: docId, channel_id: `ch-${docId}`, queue_id: qid })

  test('emits per-doc mails for 1–2 docs and combines at 3+ docs under auto, matching deterministicJobId', async () => {
    const one = createMemoryDigestHarness({ rows: threeRows, grouping: 'auto' })
    await one.run({ queueIds: ['q1'], notifications: [noticeFor('Doc1', 'q1')] })
    expect(one.enqueued).toHaveLength(1)
    expect(one.enqueued[0]!.jobId).toBe(
      deterministicJobId('digest', STRANGER, 'daily', 'Doc1', 'q1')
    )

    const two = createMemoryDigestHarness({ rows: threeRows, grouping: 'auto' })
    await two.run({
      queueIds: ['q2', 'q1'],
      notifications: [noticeFor('Doc1', 'q1'), noticeFor('Doc2', 'q2')]
    })
    expect(two.enqueued).toHaveLength(2)
    expect(two.enqueued[0]!.jobId).toBe(
      deterministicJobId('digest', STRANGER, 'daily', 'Doc1', 'q1,q2')
    )
    expect(two.enqueued[1]!.jobId).toBe(
      deterministicJobId('digest', STRANGER, 'daily', 'Doc2', 'q1,q2')
    )

    const three = createMemoryDigestHarness({ rows: threeRows, grouping: 'auto' })
    await three.run({
      queueIds: ['q3', 'q1', 'q2'],
      notifications: [noticeFor('Doc1', 'q1'), noticeFor('Doc2', 'q2'), noticeFor('Doc3', 'q3')]
    })
    expect(three.enqueued).toHaveLength(1)
    expect(three.queuedPayloads()[0]!.documents).toHaveLength(3)
    expect(three.enqueued[0]!.jobId).toBe(
      deterministicJobId('digest', STRANGER, 'daily', 'q1,q2,q3')
    )

    const forcedDoc = createMemoryDigestHarness({ rows: threeRows, grouping: 'document' })
    await forcedDoc.run({
      queueIds: ['q1', 'q2', 'q3'],
      notifications: [noticeFor('Doc1', 'q1'), noticeFor('Doc2', 'q2'), noticeFor('Doc3', 'q3')]
    })
    expect(forcedDoc.enqueued).toHaveLength(3)

    const forcedAgg = createMemoryDigestHarness({ rows: threeRows, grouping: 'aggregate' })
    await forcedAgg.run({
      queueIds: ['q1', 'q2'],
      notifications: [noticeFor('Doc1', 'q1'), noticeFor('Doc2', 'q2')]
    })
    expect(forcedAgg.enqueued).toHaveLength(1)
    expect(forcedAgg.queuedPayloads()[0]!.documents).toHaveLength(2)
  })
})

describe('deliverDigest enrichment, deferral, Last left merge, and section placement', () => {
  const DOC_ID = 'V6a648b3056yMseWrj1'
  const DOC_URL = 'https://docs.plus/api-docs'
  const apiRow = (over: Partial<PadLinkRow> = {}) =>
    row({ documentId: DOC_ID, title: 'API docs', slug: 'api-docs', ...over })

  test('drops failed stub content_changes on non-transient refusal, throw, or final-attempt transient refusal', async () => {
    const notifications = [
      carrier('Doc1', { queue_id: 'q-change' }),
      chat({ workspace_id: 'Doc1', channel_id: 'ch1', queue_id: 'q-chat' })
    ]

    // Non-transient refusal: keeps chat, drops content_changes, settles dropped change row skipped.
    const onRefused = createMemoryDigestHarness({
      rows: [row()],
      computeChanges: async () => ({ ok: false, reason: 'undecodable', error: new Error('bad') })
    })
    expect(await onRefused.run({ queueIds: ['q-change', 'q-chat'], notifications })).toEqual({
      status: 'queued',
      grouping: 'auto',
      mails: 1,
      skipped: 1,
      failed: 0
    })
    const refusedPayload = onRefused.queuedPayloads()[0]!
    const refusedDoc = refusedPayload.documents[0]!
    expect(refusedDoc.content_changes).toBeUndefined()
    expect(refusedDoc.reviewChangesUrl).toBeUndefined()
    expect(refusedDoc.channels).toHaveLength(1)
    expect(refusedPayload.queue_ids).toEqual(['q-chat'])
    expect(refusedPayload.queue_ids_by_doc).toEqual({ Doc1: ['q-chat'] })
    expect(onRefused.settled).toEqual([
      {
        queueIds: ['q-change'],
        update: { status: 'skipped', error_message: 'Not in any digest mail' }
      }
    ])

    // Compute throw on a mixed doc: keeps chat on mail, settles dropped change row failed.
    const onThrow = createMemoryDigestHarness({
      rows: [row()],
      computeChanges: async () => {
        throw new Error('gate timed out')
      }
    })
    expect(await onThrow.run({ queueIds: ['q-change', 'q-chat'], notifications })).toEqual({
      status: 'queued',
      grouping: 'auto',
      mails: 1,
      skipped: 0,
      failed: 1
    })
    const throwPayload = onThrow.queuedPayloads()[0]!
    expect(throwPayload.documents[0]!.content_changes).toBeUndefined()
    expect(throwPayload.queue_ids).toEqual(['q-chat'])
    expect(throwPayload.queue_ids_by_doc).toEqual({ Doc1: ['q-chat'] })
    expect(onThrow.settled).toEqual([
      {
        queueIds: ['q-change'],
        update: {
          status: 'failed',
          error_message: 'Digest change compute failed on final attempt'
        }
      }
    ])

    // Pure-change doc that throws with no surviving chats defers with all-changes-failed.
    const pureThrow = createMemoryDigestHarness({
      rows: [row()],
      computeChanges: async () => {
        throw new Error('gate timed out')
      }
    })
    expect(
      await pureThrow.run({
        queueIds: ['q-change'],
        notifications: [carrier('Doc1', { queue_id: 'q-change' })],
        allowDefer: false
      })
    ).toEqual({ status: 'deferred', reason: 'all-changes-failed', failedChangeDocIds: ['Doc1'] })
    expect(pureThrow.settled).toEqual([])
    expect(pureThrow.getSettingsReads()).toBe(0)

    // Transient refusals defer when allowDefer is true (0 Redis reads, 0 settlements).
    for (const reason of ['busy', 'anchor-missing'] as const) {
      const deferred = createMemoryDigestHarness({
        rows: [row()],
        computeChanges: async () => ({ ok: false, reason })
      })
      expect(
        await deferred.run({ queueIds: ['q-change', 'q-chat'], notifications, allowDefer: true })
      ).toEqual({ status: 'deferred', reason })
      expect(deferred.enqueued).toHaveLength(0)
      expect(deferred.settled).toHaveLength(0)
      expect(deferred.getSettingsReads()).toBe(0)
    }

    // Final attempt (allowDefer: false): drops only busy doc's changes, delivers sibling, settles failed vs skipped.
    const onFinalBusy = createMemoryDigestHarness({
      rows: [row(), row({ documentId: 'Doc2', slug: 'doc2', title: 'Doc 2' })],
      computeChanges: async ({ documentId }) =>
        documentId === 'Doc1' ? { ok: false, reason: 'busy' } : changesResult({ documentId })
    })
    const finalOutcome = await onFinalBusy.run({
      queueIds: ['q-busy', 'q-ok', 'q-orphan'],
      notifications: [
        carrier('Doc1', { queue_id: 'q-busy' }),
        carrier('Doc2', { queue_id: 'q-ok' })
      ],
      allowDefer: false
    })
    expect(finalOutcome).toEqual({
      status: 'queued',
      grouping: 'auto',
      mails: 1,
      skipped: 1,
      failed: 1
    })
    expect(onFinalBusy.queuedPayloads()[0]!.documents.map((d) => d.workspace_id)).toEqual(['Doc2'])
    expect(onFinalBusy.settled).toEqual([
      {
        queueIds: ['q-busy'],
        update: { status: 'failed', error_message: 'Digest change compute failed on final attempt' }
      },
      {
        queueIds: ['q-orphan'],
        update: { status: 'skipped', error_message: 'Not in any digest mail' }
      }
    ])
  })

  test('settles dropped content_change rows independently on mixed change + chat docs', async () => {
    const mixed = [
      carrier('Doc1', { queue_id: 'q-change-1' }),
      carrier('Doc1', { queue_id: 'q-change-2' }),
      chat({ workspace_id: 'Doc1', channel_id: 'ch1', queue_id: 'q-chat-1' })
    ]

    // Final-attempt transient failure: chat mail carries only chat id; change rows settle failed.
    const onFinalFailure = createMemoryDigestHarness({
      rows: [row()],
      computeChanges: async () => ({ ok: false, reason: 'busy' })
    })
    expect(
      await onFinalFailure.run({
        queueIds: ['q-change-1', 'q-change-2', 'q-chat-1', 'q-orphan'],
        notifications: mixed,
        allowDefer: false
      })
    ).toEqual({ status: 'queued', grouping: 'auto', mails: 1, skipped: 1, failed: 2 })
    const failedPayload = onFinalFailure.queuedPayloads()[0]!
    expect(failedPayload.documents[0]!.content_changes).toBeUndefined()
    expect(failedPayload.queue_ids).toEqual(['q-chat-1'])
    expect(failedPayload.queue_ids_by_doc).toEqual({ Doc1: ['q-chat-1'] })
    expect(onFinalFailure.settled).toEqual([
      {
        queueIds: ['q-change-1', 'q-change-2'],
        update: { status: 'failed', error_message: 'Digest change compute failed on final attempt' }
      },
      {
        queueIds: ['q-orphan'],
        update: { status: 'skipped', error_message: 'Not in any digest mail' }
      }
    ])

    // Unchanged window on a mixed doc: chat mail carries only chat id; change rows settle skipped.
    const onUnchanged = createMemoryDigestHarness({
      rows: [row()],
      computeChanges: async () =>
        changesResult({ documentId: 'Doc1', changed: false, sections: [] })
    })
    expect(
      await onUnchanged.run({
        queueIds: ['q-change-1', 'q-change-2', 'q-chat-1'],
        notifications: mixed
      })
    ).toEqual({ status: 'queued', grouping: 'auto', mails: 1, skipped: 2, failed: 0 })
    const unchangedPayload = onUnchanged.queuedPayloads()[0]!
    expect(unchangedPayload.documents[0]!.content_changes).toBeUndefined()
    expect(unchangedPayload.queue_ids).toEqual(['q-chat-1'])
    expect(unchangedPayload.queue_ids_by_doc).toEqual({ Doc1: ['q-chat-1'] })
    expect(onUnchanged.settled).toEqual([
      {
        queueIds: ['q-change-1', 'q-change-2'],
        update: { status: 'skipped', error_message: 'Not in any digest mail' }
      }
    ])
  })

  test('queries readLastVisits only for documents that carry content_changes', async () => {
    const requestedDocIds: string[][] = []
    const harness = createMemoryDigestHarness({
      rows: [row({ documentId: 'DocChat' }), row({ documentId: 'DocChange', slug: 'doc-change' })],
      readLastVisits: async (_reader, docIds) => {
        requestedDocIds.push(docIds)
        return new Map()
      }
    })
    await harness.run({
      queueIds: ['q-chat', 'q-change'],
      notifications: [
        chat({ workspace_id: 'DocChat', channel_id: 'ch1', queue_id: 'q-chat' }),
        carrier('DocChange', { queue_id: 'q-change' })
      ]
    })
    expect(requestedDocIds).toEqual([['DocChange']])
  })

  test('merges frozen baseline_at with live Last left, clamps to retentionDays, and survives readLastVisits throws', async () => {
    const frozenIso = '2026-09-03T08:00:00.000Z'
    const observedSince: string[] = []
    const rescued = createMemoryDigestHarness({
      rows: [apiRow()],
      readLastVisits: async () => {
        throw new Error('PostgREST timeout')
      },
      computeChanges: async ({ since }) => {
        observedSince.push(since.toISOString())
        return changesResult({
          documentId: DOC_ID,
          sections: [
            section({
              text: 'New Intro',
              previousText: 'Old Intro',
              tocId: 'intro',
              magnitude: { wordsAdded: 5, wordsRemoved: 2, blocksBefore: 2, blocksAfter: 2 }
            })
          ]
        })
      }
    })
    await rescued.run({
      notifications: [
        carrier(DOC_ID, { baseline_at: '2026-09-03T04:00:00.000Z' }),
        carrier(DOC_ID, { baseline_at: frozenIso }),
        carrier(DOC_ID, { baseline_at: 'not-a-date' })
      ]
    })
    expect(observedSince).toEqual([frozenIso])
    const doc = rescued.queuedPayloads()[0]!.documents[0]!
    expect(doc.content_changes?.fromLastLeft).toBe(true)
    expect(doc.content_changes?.since).toBe(frozenIso)
    expect(doc.reviewChangesUrl).toBe(
      `${DOC_URL}#history?compare=since&since=${encodeURIComponent(frozenIso)}`
    )
    expect(doc.content_changes?.sections?.[0]?.previousText).toBe('Old Intro')
    expect(doc.content_changes?.sections?.[0]?.magnitude).toEqual({
      wordsAdded: 5,
      wordsRemoved: 2
    })

    // Newer live Last left beats older frozen baseline_at.
    const liveVisit = new Date(NOW.getTime() - 17 * 60 * 1000)
    const liveWins = createMemoryDigestHarness({
      rows: [apiRow()],
      lastVisits: new Map([[DOC_ID, liveVisit]])
    })
    await liveWins.run({
      notifications: [carrier(DOC_ID, { baseline_at: frozenIso })]
    })
    expect(liveWins.queuedPayloads()[0]!.documents[0]!.content_changes?.since).toBe(
      liveVisit.toISOString()
    )
    expect(liveWins.queuedPayloads()[0]!.documents[0]!.content_changes?.fromLastLeft).toBe(true)

    // Frequency fallbacks (daily 1d / weekly 7d), retention floor clamp, and disabled retention (0).
    const probeSince = async (opts: {
      visit: Date | null
      frequency: 'daily' | 'weekly'
      retentionDays: number
    }) => {
      let seenSince: Date | undefined
      const h = createMemoryDigestHarness({
        rows: [apiRow()],
        lastVisits: new Map([[DOC_ID, opts.visit]]),
        retentionDays: opts.retentionDays,
        computeChanges: async ({ since }) => {
          seenSince = since
          return changesResult({ documentId: DOC_ID })
        }
      })
      await h.run({ frequency: opts.frequency, notifications: [carrier(DOC_ID)] })
      return {
        since: seenSince!,
        fromLastLeft: h.queuedPayloads()[0]!.documents[0]!.content_changes?.fromLastLeft
      }
    }

    expect(
      (await probeSince({ visit: null, frequency: 'daily', retentionDays: 30 })).since.getTime()
    ).toBe(NOW.getTime() - DAY)
    expect(
      (await probeSince({ visit: null, frequency: 'weekly', retentionDays: 30 })).since.getTime()
    ).toBe(NOW.getTime() - 7 * DAY)
    const stale = new Date(NOW.getTime() - 120 * DAY)
    const clamped = await probeSince({ visit: stale, frequency: 'daily', retentionDays: 30 })
    expect(clamped.since.getTime()).toBe(NOW.getTime() - 30 * DAY)
    expect(clamped.fromLastLeft).toBe(false)

    const unclamped = await probeSince({ visit: stale, frequency: 'daily', retentionDays: 0 })
    expect(unclamped.since.getTime()).toBe(stale.getTime())
    expect(unclamped.fromLastLeft).toBe(true)

    // Unchanged window drops content_changes and skips pure-change digest.
    const unchanged = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async () =>
        changesResult({ documentId: DOC_ID, changed: false, sections: [] })
    })
    expect(await unchanged.run({ notifications: [carrier(DOC_ID)] })).toEqual({
      status: 'skipped',
      reason: 'empty'
    })
  })

  test('starts null-lastVisit window at carrier since - 60s (with unparseable fallback) and excludes recipient from contributorCount (#452)', async () => {
    let seenSince: Date | undefined
    const earlierCarrierHarness = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async ({ since }) => {
        seenSince = since
        return changesResult({ documentId: DOC_ID })
      }
    })
    await earlierCarrierHarness.run({
      recipientId: OWNER,
      notifications: [carrier(DOC_ID, { created_at: '2026-09-02T10:00:00.000Z' })]
    })
    expect(seenSince?.toISOString()).toBe('2026-09-02T09:59:00.000Z')
    const earlierDoc = earlierCarrierHarness.queuedPayloads()[0]!.documents[0]!
    expect(earlierDoc.content_changes?.since).toBe('2026-09-02T09:59:00.000Z')
    expect(earlierDoc.content_changes?.fromLastLeft).toBe(false)

    let fallbackSince: Date | undefined
    const invalidCarrierHarness = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async ({ since }) => {
        fallbackSince = since
        return changesResult({ documentId: DOC_ID })
      }
    })
    await invalidCarrierHarness.run({
      recipientId: OWNER,
      notifications: [carrier(DOC_ID, { created_at: 'not-a-date' })]
    })
    expect(fallbackSince?.toISOString()).toBe('2026-09-03T00:00:00.000Z')

    const profile = (id: string, name: string): ProfileLite => ({
      id,
      username: name.toLowerCase(),
      avatar_url: null,
      avatar_updated_at: null,
      full_name: name,
      display_name: name
    })

    const twoContributors = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async () =>
        changesResult({
          documentId: DOC_ID,
          contributors: [profile(OWNER, 'Owner'), profile(STRANGER, 'Ada')]
        })
    })
    await twoContributors.run({ recipientId: OWNER, notifications: [carrier(DOC_ID)] })
    expect(
      twoContributors.queuedPayloads()[0]!.documents[0]!.content_changes?.contributorCount
    ).toBe(1)

    const onlyRecipient = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async () =>
        changesResult({
          documentId: DOC_ID,
          contributors: [profile(OWNER, 'Owner')]
        })
    })
    await onlyRecipient.run({ recipientId: OWNER, notifications: [carrier(DOC_ID)] })
    expect(
      onlyRecipient.queuedPayloads()[0]!.documents[0]!.content_changes?.contributorCount
    ).toBeUndefined()
  })

  test('names a doc by slug when title is null/blank, counts content-change docs as 1, and renders daily wording', async () => {
    for (const title of [null, '']) {
      const h = createMemoryDigestHarness({ rows: [apiRow({ title })] })
      await h.run({ notifications: [carrier(DOC_ID)] })
      const doc = h.queuedPayloads()[0]!.documents[0]!
      expect(doc.name).toBe('api-docs')
      expect(countDigestItems([doc])).toBe(1)

      const { html, text } = buildDigestEmail({
        recipientName: 'Ada',
        frequency: 'daily',
        documents: [doc],
        periodEnd: '2026-09-03T00:00:00.000Z'
      })
      expect(html).toContain('✏️ Changed in the last day.')
      expect(text).toContain('✏️ Changed in the last day.')
    }
  })

  test('encodes tocId, keeps removed headings in document order, and drops chat-only headings under fit', async () => {
    const orderedHarness = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async () =>
        changesResult({
          documentId: DOC_ID,
          sections: [
            section({ text: '', level: 0, tocId: 'preamble' }),
            section({
              text: 'Alpha',
              tocId: 'deep id&1',
              children: [section({ text: 'Beta', level: 2, tocId: 'beta', status: 'removed' })]
            }),
            section({ text: 'Sibling', tocId: null, status: 'added' })
          ]
        })
    })
    await orderedHarness.run({ notifications: [carrier(DOC_ID)] })
    const rows = orderedHarness.queuedPayloads()[0]!.documents[0]!.content_changes!.sections!
    expect(rows.map((r) => r.text)).toEqual(['', 'Alpha', 'Beta', 'Sibling'])
    expect(rows[0]!.url).toBe(DOC_URL)
    expect(rows[1]!.url).toBe(`${DOC_URL}?id=deep+id%261`)
    expect(rows[3]!.url).toBe(DOC_URL)

    const chatHarness = createMemoryDigestHarness({
      rows: [apiRow()],
      computeChanges: async () =>
        changesResult({
          documentId: DOC_ID,
          sections: [
            section({ text: 'Quiet', tocId: 'quiet', status: 'unchanged' }),
            section({ text: 'Moved', tocId: 'moved', status: 'moved' })
          ]
        })
    })
    await chatHarness.run({
      notifications: [
        carrier(DOC_ID),
        chat({
          workspace_id: DOC_ID,
          channel_id: 'quiet',
          channel_name: 'quiet',
          message_preview: 'Only a chat here.'
        }),
        chat({
          workspace_id: DOC_ID,
          channel_id: 'moved',
          channel_name: 'moved',
          message_preview: 'Moved it up.'
        })
      ]
    })
    const enriched = chatHarness.queuedPayloads()[0]!.documents[0]!
    expect(enriched.content_changes?.sections?.map((r) => r.text)).toEqual(['Quiet', 'Moved'])
    const fitted = fitDigestDocuments(
      {
        recipientName: 'Ada',
        frequency: 'daily',
        documents: [enriched],
        periodEnd: '2026-09-03T00:00:00.000Z'
      },
      1
    )
    expect(fitted[0]!.content_changes?.sections?.map((r) => r.text)).toEqual(['Moved'])
    expect(fitted[0]!.content_changes?.sections?.[0]!.chats).toBeUndefined()
  })
})

describe('gateDigestAtSendTime & reconcileDigestSendRows (single visibility + queue-id seam)', () => {
  const makeDigestDoc = (id: string, slug: string): DigestDocument => ({
    name: slug,
    slug,
    url: `${APP}/${slug}`,
    workspace_id: id,
    channels: []
  })

  test('shares one visibility & queue-id partition rule across send-time gate and EmailSentLog dedupe retry', async () => {
    const payload: DigestEmailRequest = {
      to: 'reader@docs.plus',
      recipient_name: 'Reader',
      recipient_id: STRANGER,
      frequency: 'daily',
      documents: [makeDigestDoc('doc-pub', 'pub'), makeDigestDoc('doc-priv', 'priv')],
      period_end: NOW.toISOString(),
      queue_ids: ['q-pub', 'q-priv-1', 'q-priv-2'],
      queue_ids_by_doc: { 'doc-pub': ['q-pub'], 'doc-priv': ['q-priv-1', 'q-priv-2'] }
    }
    const liveRows = [
      row({ documentId: 'doc-pub', slug: 'pub', isPrivate: false }),
      row({ documentId: 'doc-priv', slug: 'priv', isPrivate: true })
    ]

    const gated = await gateDigestAtSendTime(payload, {
      readRecipient: async () => ({
        deleted_at: null,
        notification_preferences: { email_enabled: true }
      }),
      readPadRows: async () => liveRows
    })
    expect(gated.action).toBe('send')
    if (gated.action === 'send') {
      expect(gated.payload.documents.map((d) => d.workspace_id)).toEqual(['doc-pub'])
      expect(gated.payload.queue_ids).toEqual(['q-pub'])
      expect(gated.payload.queue_ids_by_doc).toEqual({ 'doc-pub': ['q-pub'] })
      expect(gated.skippedQueueIds).toEqual(['q-priv-1', 'q-priv-2'])
    }

    const reconciled = reconcileDigestSendRows(payload, liveRows)
    expect(reconciled.keptQueueIds).toEqual(['q-pub'])
    expect(reconciled.droppedQueueIds).toEqual(['q-priv-1', 'q-priv-2'])

    // Legacy job without queue_ids_by_doc keeps all queue_ids when any doc survives, drops all when none survive.
    const { queue_ids_by_doc: _omitted, ...legacyPayload } = payload
    expect(reconcileDigestSendRows(legacyPayload, liveRows).keptQueueIds).toEqual([
      'q-pub',
      'q-priv-1',
      'q-priv-2'
    ])
    expect(
      reconcileDigestSendRows(legacyPayload, [
        row({ documentId: 'doc-pub', slug: 'pub', isPrivate: true }),
        row({ documentId: 'doc-priv', slug: 'priv', isPrivate: true })
      ])
    ).toEqual({
      allowedDocuments: [],
      keptQueueIds: [],
      droppedQueueIds: ['q-pub', 'q-priv-1', 'q-priv-2'],
      keptQueueIdsByDoc: undefined
    })
  })
})

describe('deliverDigest heading labels (zero Y.Doc decode)', () => {
  const fullCardData = {
    v: 1,
    blocks: [],
    outline: {
      title: 'Product Roadmap',
      titleId: 'title-toc-1',
      items: [
        { id: 'sec-pricing', level: 2, text: 'Pricing tiers', parent: -1, blocks: [] },
        { id: 'sec-launch', level: 2, text: 'Launch checklist', parent: -1, blocks: [] }
      ]
    }
  }

  test('never leaks raw 32-char UUID channel names in deliverDigest', async () => {
    const rawUuid = '550e8400-e29b-41d4-a716-446655440000'
    const harness = createMemoryDigestHarness({ rows: [row({ cardData: fullCardData })] })
    await harness.run({
      notifications: [
        chat({ channel_id: 'c-1', heading_id: 'sec-pricing', channel_name: rawUuid }),
        chat({ channel_id: 'c-2', heading_id: rawUuid, channel_name: rawUuid })
      ]
    })
    const doc = harness.queuedPayloads()[0]!.documents[0]!
    expect(doc.channels.map((c) => c.name)).toEqual(['Pricing tiers', 'Removed section'])
    expect(doc.notificationsUrl).toBe('https://docs.plus/quarterly-plan#notifications')
    expect(doc.docUnreadCount).toBe(2)

    const legacyHarness = createMemoryDigestHarness({ rows: [row({ cardData: null })] })
    await legacyHarness.run({
      notifications: [chat({ channel_id: 'c-3', heading_id: rawUuid, channel_name: rawUuid })]
    })
    expect(legacyHarness.queuedPayloads()[0]!.documents[0]!.channels[0]!.name).toBe('Section')
  })
})

describe('readDigestSettings & writeDigestSettings (1-MGET Redis settings)', () => {
  test('returns defaults when Redis is null or errors, and reads both keys in 1 MGET', async () => {
    expect(await readDigestSettings(null)).toEqual({
      grouping: 'auto',
      maxKb: DEFAULT_DIGEST_MAX_KB
    })

    const failing = {
      mget: async () => {
        throw new Error('redis unavailable')
      }
    }
    expect(await readDigestSettings(failing)).toEqual({
      grouping: 'auto',
      maxKb: DEFAULT_DIGEST_MAX_KB
    })

    const redis = createMemoryRedis()
    let mgetCalls = 0
    const origMget = redis.mget.bind(redis)
    const countedRedis = {
      mget: async (...keys: string[]) => {
        mgetCalls++
        return origMget(...keys)
      },
      set: redis.set.bind(redis)
    }

    expect(await readDigestSettings(countedRedis)).toEqual({
      grouping: 'auto',
      maxKb: DEFAULT_DIGEST_MAX_KB
    })
    expect(mgetCalls).toBe(1)

    // Full write returns merged settings directly without an extra MGET.
    const full = await writeDigestSettings(countedRedis, { grouping: 'aggregate', maxKb: 72 })
    expect(full).toEqual({ grouping: 'aggregate', maxKb: 72 })
    expect(mgetCalls).toBe(1)

    // Partial write updates one key and merges the other from Redis in 1 MGET.
    const partial = await writeDigestSettings(countedRedis, { maxKb: 64 })
    expect(partial).toEqual({ grouping: 'aggregate', maxKb: 64 })
    expect(mgetCalls).toBe(2)

    // Out-of-range or malformed Redis values fall back safely.
    await redis.set('email:digest-grouping', 'bogus')
    await redis.set('email:digest-max-kb', '9999')
    expect(await readDigestSettings(countedRedis)).toEqual({
      grouping: 'auto',
      maxKb: DEFAULT_DIGEST_MAX_KB
    })
  })
})
