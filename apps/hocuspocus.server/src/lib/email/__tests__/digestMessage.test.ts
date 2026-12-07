import { buildDigestEmail, countDigestItems, fitDigestDocuments } from '@docs.plus/email-templates'
import { describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import { createMemoryRedis } from '../../../../tests/helpers/memory-redis'
import type { ComputeOutcome, SectionNode } from '../../../modules/document-changes/types'
import type { DigestDocument } from '../../../types/email.types'
import { type PadLinkRow, resolveContentChangeAudience } from '../../padLink'
import { sanitizePlainText } from '../../sanitizePlainText'
import {
  buildDigestDocuments,
  decideDigestOutcome,
  DEFAULT_DIGEST_MAX_KB,
  type DigestRawNotification,
  enrichDigestDocuments,
  groupDigestDocuments,
  parseLastVisitStamp,
  planDigestMails,
  readDigestSettings,
  resolveDigestSince,
  resolveHeadingLabel,
  visibleDigestDocuments,
  writeDigestSettings
} from '../digest'

const OWNER = 'owner-uuid'
const STRANGER = 'stranger-uuid'
const APP = 'https://docs.plus'

const row = (over: Partial<PadLinkRow> = {}): PadLinkRow => ({
  documentId: 'Doc1',
  title: 'Quarterly plan',
  slug: 'quarterly-plan',
  isPrivate: false,
  ownerId: OWNER,
  deletedAt: null,
  ...over
})

// The real rule reads from `contentChangeAudience`, so this suite proves that a
// private title cannot reach a non-owner. A stub would prove only itself.
describe('visibleDigestDocuments privacy gate', () => {
  test('a public document reaches any recipient, with its human name', () => {
    const map = visibleDigestDocuments([row()], STRANGER)
    expect(map.get('Doc1')).toEqual({ title: 'Quarterly plan', slug: 'quarterly-plan' })
  })

  test('a private document reaches its owner', () => {
    expect(visibleDigestDocuments([row({ isPrivate: true })], OWNER).has('Doc1')).toBe(true)
  })

  test('a private document reaches nobody else, so its title never escapes', () => {
    expect(visibleDigestDocuments([row({ isPrivate: true })], STRANGER).size).toBe(0)
  })

  test('a private document with no owner reaches nobody', () => {
    expect(visibleDigestDocuments([row({ isPrivate: true, ownerId: null })], OWNER).size).toBe(0)
  })

  test('a trashed document reaches nobody, its owner included', () => {
    expect(
      visibleDigestDocuments([row({ deletedAt: new Date('2026-09-01T00:00:00.000Z') })], OWNER).size
    ).toBe(0)
  })

  test('one refused row does not cost the others', () => {
    const map = visibleDigestDocuments(
      [row({ isPrivate: true }), row({ documentId: 'Doc2', slug: 'notes' })],
      STRANGER
    )
    expect([...map.keys()]).toEqual(['Doc2'])
  })
})

describe('parseLastVisitStamp', () => {
  test('an absent stamp is no Last left', () => {
    expect(parseLastVisitStamp(null)).toBeNull()
    expect(parseLastVisitStamp(undefined)).toBeNull()
    expect(parseLastVisitStamp('')).toBeNull()
  })

  test('an unreadable stamp is no Last left, rather than an Invalid Date', () => {
    expect(parseLastVisitStamp('never')).toBeNull()
  })

  test('a readable stamp keeps its instant', () => {
    expect(parseLastVisitStamp('2026-09-06T08:30:00.000Z')?.toISOString()).toBe(
      '2026-09-06T08:30:00.000Z'
    )
  })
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
    created_at: '2026-09-07T10:00:00.000Z',
    ...over
  }) as DigestRawNotification

const carrier = (documentId: string): DigestRawNotification =>
  chat({ notification_type: 'content_change', channel_id: documentId, workspace_id: documentId })

/** Build then decide, as `processDigestMessage` does, with the real privacy gate. */
const digest = (notifications: DigestRawNotification[], rows: PadLinkRow[], reader = STRANGER) => {
  const built = buildDigestDocuments(notifications, visibleDigestDocuments(rows, reader), APP)
  return decideDigestOutcome({ documents: built.documents, metaReadFailed: false })
}

describe('digest links and leave-out', () => {
  test('every link carries the pad slug, never workspace_slug', () => {
    const outcome = digest([chat()], [row()])
    if (outcome.kind !== 'send') throw new Error(`expected send, got ${outcome.kind}`)
    const [doc] = outcome.documents
    expect(doc.url).toBe('https://docs.plus/quarterly-plan')
    expect(doc.channels[0].url).toBe('https://docs.plus/quarterly-plan?chatroom=ch1')
    expect(doc.channels[0].notifications[0].action_url).toBe(
      'https://docs.plus/quarterly-plan?chatroom=ch1'
    )
  })

  test('a document the reader cannot open leaves out, chat and block alike', () => {
    const outcome = digest(
      [chat(), carrier('Doc1'), chat({ workspace_id: 'Doc2', channel_id: 'ch2' })],
      [row({ isPrivate: true }), row({ documentId: 'Doc2', slug: 'notes' })]
    )
    if (outcome.kind !== 'send') throw new Error(`expected send, got ${outcome.kind}`)
    expect(outcome.documents.map((doc) => doc.workspace_id)).toEqual(['Doc2'])
  })

  test('a digest of only unopenable documents is skipped, so its rows settle', () => {
    const trashed = row({ deletedAt: new Date('2026-09-01T00:00:00.000Z') })
    expect(digest([chat(), carrier('Doc1')], [trashed], OWNER).kind).toBe('skip')
  })

  test('a document with no metadata row leaves out', () => {
    expect(digest([chat()], []).kind).toBe('skip')
  })
})

describe('decideDigestOutcome', () => {
  test('the defer arm runs ahead of the empty arm', () => {
    // Acking an empty read marks the carriers read, and the dedupe eats the next fan-out.
    const built = buildDigestDocuments([chat(), carrier('Doc1')], new Map(), APP)
    const outcome = decideDigestOutcome({ documents: built.documents, metaReadFailed: true })
    expect(outcome.kind).toBe('defer')
  })
})

/** Each mail's queue ids, then the left-over ones, from the plan `processDigestMessage` sends. */
const mailQueueIds = (notifications: DigestRawNotification[], rows: PadLinkRow[]) => {
  const built = buildDigestDocuments(notifications, visibleDigestDocuments(rows, STRANGER), APP)
  // Enrichment drops a carrier block whose window did not change.
  const documents = built.documents.map((doc) =>
    doc.workspace_id === 'Doc3' ? { ...doc, content_changes: undefined } : doc
  )
  const outcome = decideDigestOutcome({ documents, metaReadFailed: false })
  if (outcome.kind !== 'send') throw new Error(`expected send, got ${outcome.kind}`)
  const plan = planDigestMails(outcome.documents, {
    grouping: 'document',
    queueIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
    queueIdsByDocument: built.queueIdsByDocument
  })
  return { perMail: plan.mails.map((mail) => mail.queueIds), leftOver: plan.leftOver }
}

describe('digest queue ids per mail', () => {
  const rows = [
    row(),
    row({ documentId: 'Doc2', slug: 'notes' }),
    row({ documentId: 'Doc3', slug: 'empty' }),
    row({ documentId: 'Secret', slug: 'secret', isPrivate: true })
  ]
  const notifications = [
    chat({ queue_id: 'q1' }),
    chat({ queue_id: 'q2', workspace_id: 'Doc2', channel_id: 'ch2' }),
    { ...carrier('Doc3'), queue_id: 'q3' },
    chat({ queue_id: 'q4', workspace_id: 'Secret', channel_id: 'ch4' }),
    // The channel row is gone, so the chat maps to no document.
    chat({ queue_id: 'q5', workspace_id: null, channel_id: 'gone' })
  ]

  test('each mail settles its own rows; the rest settle skipped', () => {
    // q6 is a row whose notification the SQL join dropped.
    expect(mailQueueIds(notifications, rows)).toEqual({
      perMail: [['q1'], ['q2']],
      leftOver: ['q3', 'q4', 'q5', 'q6']
    })
  })

  test('a message without per-notification ids keeps every id on every mail', () => {
    const old = notifications.map(({ queue_id, ...n }) => n)
    const all = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6']
    expect(mailQueueIds(old, rows)).toEqual({ perMail: [all, all], leftOver: [] })
  })
})

describe('resolveHeadingLabel (zero Y.Doc decode)', () => {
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

  test('resolves workspace chat, title heading, TOC items, legacy null, truncated TOC, and removed sections', () => {
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'Doc1')).toBe('Workspace chat')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'title-toc-1')).toBe('Product Roadmap')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'sec-pricing')).toBe('Pricing tiers')
    expect(resolveHeadingLabel(fullCardData, 'Doc1', 'deleted-toc-id')).toBe('Removed section')
    expect(resolveHeadingLabel(null, 'Doc1', 'sec-pricing')).toBeNull()
    expect(
      resolveHeadingLabel(
        { ...fullCardData, outline: { ...fullCardData.outline, truncated: true } },
        'Doc1',
        'beyond-200-id'
      )
    ).toBeNull()
  })

  test('never leaks raw 32-char UUID channel names in buildDigestDocuments', () => {
    const rawUuid = '550e8400-e29b-41d4-a716-446655440000'
    const visible = visibleDigestDocuments([row({ cardData: fullCardData })], STRANGER)
    const { documents } = buildDigestDocuments(
      [
        chat({ channel_id: 'c-1', heading_id: 'sec-pricing', channel_name: rawUuid }),
        chat({ channel_id: 'c-2', heading_id: rawUuid, channel_name: rawUuid })
      ],
      visible,
      APP
    )
    expect(documents[0]?.channels.map((c) => c.name)).toEqual(['Pricing tiers', 'Removed section'])
    expect(documents[0]?.notificationsUrl).toBe('https://docs.plus/quarterly-plan#notifications')
    expect(documents[0]?.docUnreadCount).toBe(2)

    const legacyVisible = visibleDigestDocuments([row({ cardData: null })], STRANGER)
    const legacy = buildDigestDocuments(
      [chat({ channel_id: 'c-3', heading_id: rawUuid, channel_name: rawUuid })],
      legacyVisible,
      APP
    )
    expect(legacy.documents[0]?.channels[0]?.name).toBe('Section')
  })
})

describe('adaptive auto digest grouping (R8)', () => {
  const makeDoc = (id: string) => ({
    name: id,
    slug: id.toLowerCase(),
    url: `${APP}/${id.toLowerCase()}`,
    workspace_id: id,
    channels: []
  })

  test('emits per-document mails for 1–2 docs and combines at 3+ docs under auto', () => {
    const one = [makeDoc('Doc1')]
    const two = [makeDoc('Doc1'), makeDoc('Doc2')]
    const three = [makeDoc('Doc1'), makeDoc('Doc2'), makeDoc('Doc3')]

    expect(groupDigestDocuments(one, 'auto')).toHaveLength(1)
    expect(groupDigestDocuments(two, 'auto')).toHaveLength(2)
    expect(groupDigestDocuments(three, 'auto')).toEqual([three])
    expect(groupDigestDocuments(three, 'document')).toHaveLength(3)
    expect(groupDigestDocuments(two, 'aggregate')).toEqual([two])
  })
})

describe('sanitizePlainText Bidi stripping and code-point truncation', () => {
  test('strips Bidi override/isolate controls and never splits surrogate pairs', () => {
    expect(sanitizePlainText('hello \u202Eworld\u2066!', 50)).toBe('hello world!')
    // 5 astral emoji (10 UTF-16 code units, 5 code points): slicing at 3 keeps 3 intact emoji.
    expect(sanitizePlainText('🎉🚀🔥✨💡', 3)).toBe('🎉🚀🔥')
  })
})

describe('enrichDigestDocuments — drops failed stub blocks', () => {
  const silentLogger = { warn: () => {}, info: () => {}, debug: () => {} } as unknown as Logger

  test('drops content_changes stub when compute fails or throws', async () => {
    const built = buildDigestDocuments(
      [carrier('Doc1'), chat({ workspace_id: 'Doc1', channel_id: 'ch1' })],
      visibleDigestDocuments([row()], STRANGER),
      APP
    )

    const onRefused = await enrichDigestDocuments(built.documents, {
      computeChanges: async () => ({ ok: false, reason: 'undecodable', error: new Error('bad') }),
      readLastVisits: async () => new Map(),
      logger: silentLogger,
      recipientId: STRANGER,
      frequency: 'daily',
      now: new Date('2026-12-02T12:00:00.000Z'),
      retentionDays: 30,
      appUrl: APP
    })
    expect(onRefused.deferReason).toBeNull()
    expect(onRefused.documents[0]?.content_changes).toBeUndefined()
    expect(onRefused.documents[0]?.reviewChangesUrl).toBeUndefined()
    expect(onRefused.documents[0]?.channels).toHaveLength(1)

    const onThrow = await enrichDigestDocuments(built.documents, {
      computeChanges: async () => {
        throw new Error('gate timed out')
      },
      readLastVisits: async () => new Map(),
      logger: silentLogger,
      recipientId: STRANGER,
      frequency: 'daily',
      now: new Date('2026-12-02T12:00:00.000Z'),
      retentionDays: 30,
      appUrl: APP
    })
    expect(onThrow.deferReason).toBeNull()
    expect(onThrow.failedChangeDocIds).toEqual(['Doc1'])
    expect(onThrow.documents[0]?.content_changes).toBeUndefined()
    expect(onThrow.documents[0]?.reviewChangesUrl).toBeUndefined()

    // On final attempt (allowDefer: false), a transient refusal drops only that doc's changes,
    // keeps its chats intact, and reports the doc in failedChangeDocIds.
    const onFinalBusy = await enrichDigestDocuments(built.documents, {
      computeChanges: async () => ({ ok: false, reason: 'busy' }),
      readLastVisits: async () => new Map(),
      logger: silentLogger,
      recipientId: STRANGER,
      frequency: 'daily',
      now: new Date('2026-12-02T12:00:00.000Z'),
      retentionDays: 30,
      appUrl: APP,
      allowDefer: false
    })
    expect(onFinalBusy.deferReason).toBeNull()
    expect(onFinalBusy.failedChangeDocIds).toEqual(['Doc1'])
    expect(onFinalBusy.documents[0]?.content_changes).toBeUndefined()
    expect(onFinalBusy.documents[0]?.channels).toHaveLength(1)

    // When readLastVisits throws, frozen baseline_at still anchors compute cleanly.
    const frozenIso = '2026-12-01T08:00:00.000Z'
    const builtMultiCarrier = buildDigestDocuments(
      [
        { ...carrier('Doc1'), baseline_at: '2026-12-01T04:00:00.000Z' },
        { ...carrier('Doc1'), baseline_at: frozenIso },
        { ...carrier('Doc1'), baseline_at: 'not-a-date' }
      ],
      visibleDigestDocuments([row()], STRANGER),
      APP
    )
    expect(builtMultiCarrier.baselineByDocument.get('Doc1')?.toISOString()).toBe(frozenIso)
    const observedSince: string[] = []
    const rescued = await enrichDigestDocuments(builtMultiCarrier.documents, {
      computeChanges: async ({ since }) => {
        observedSince.push(since.toISOString())
        return {
          ok: true,
          result: {
            documentId: 'Doc1',
            since,
            until: new Date('2026-12-02T12:00:00.000Z'),
            baseline: null,
            head: { version: 2, createdAt: new Date('2026-12-02T12:00:00.000Z') },
            changed: true,
            summary: {
              sectionsAdded: 0,
              sectionsRemoved: 0,
              sectionsModified: 1,
              sectionsMoved: 0,
              wordsAdded: 2,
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
                magnitude: { wordsAdded: 2, wordsRemoved: 0, blocksBefore: 1, blocksAfter: 1 },
                children: []
              }
            ]
          }
        }
      },
      readLastVisits: async () => {
        throw new Error('PostgREST timeout')
      },
      logger: silentLogger,
      recipientId: STRANGER,
      frequency: 'daily',
      now: new Date('2026-12-02T12:00:00.000Z'),
      retentionDays: 30,
      appUrl: APP,
      baselineByDocument: builtMultiCarrier.baselineByDocument
    })
    expect(observedSince).toEqual([frozenIso])
    expect(rescued.failedChangeDocIds).toEqual([])
    expect(rescued.documents[0]?.content_changes?.fromLastLeft).toBe(true)
    expect(rescued.documents[0]?.content_changes?.sections).toHaveLength(1)

    // Transient decode/retention refusals defer the digest instead of dropping changes.
    for (const reason of ['busy', 'anchor-missing'] as const) {
      const deferred = await enrichDigestDocuments(built.documents, {
        computeChanges: async () => ({ ok: false, reason }),
        readLastVisits: async () => new Map(),
        logger: silentLogger,
        recipientId: STRANGER,
        frequency: 'daily',
        now: new Date('2026-12-02T12:00:00.000Z'),
        retentionDays: 30,
        appUrl: APP
      })
      expect(deferred.deferReason).toBe(reason)
      expect(
        decideDigestOutcome({
          documents: deferred.documents,
          metaReadFailed: false,
          enrichmentDeferred: deferred.deferReason !== null
        })
      ).toEqual({ kind: 'defer' })
    }
  })
})

describe('resolveContentChangeAudience guard order', () => {
  test('enforces tombstone > public > owner > private-no-owner precedence', () => {
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: false, ownerId: OWNER })
    ).toEqual({ kind: 'all' })
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: true, ownerId: OWNER })
    ).toEqual({ kind: 'owner', onlyUser: OWNER })
    expect(
      resolveContentChangeAudience({ deletedAt: null, isPrivate: true, ownerId: null }).kind
    ).toBe('none')
    expect(
      resolveContentChangeAudience({
        deletedAt: new Date('2026-09-01T00:00:00.000Z'),
        isPrivate: false,
        ownerId: null
      }).kind
    ).toBe('none')
  })
})

describe('digest enrichment, Last left window & countDigestItems', () => {
  const DOC_ID = 'V6a648b3056yMseWrj1'
  const DOC_URL = 'https://docs.plus/api-docs'
  const DAY = 24 * 60 * 60 * 1000
  const NOW = new Date('2026-09-04T00:00:00.000Z')
  const silentLogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {}
  } as unknown as Logger

  const enrichableDoc = (documentId = DOC_ID): DigestDocument => ({
    name: 'API docs',
    slug: 'api-docs',
    url: DOC_URL,
    workspace_id: documentId,
    channels: [],
    content_changes: {
      document_id: documentId,
      fromLastLeft: false,
      since: '2026-09-02T10:00:00.000Z'
    }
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
    over: { changed?: boolean; sections?: SectionNode[] } = {}
  ): ComputeOutcome => ({
    ok: true,
    result: {
      documentId: DOC_ID,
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
        contributors: []
      },
      sections: over.sections ?? []
    }
  })

  const enrichDeps = (over: Record<string, unknown> = {}) => ({
    computeChanges: async () => changesResult(),
    readLastVisits: async (_reader: string, ids: string[]) => new Map(ids.map((id) => [id, null])),
    logger: silentLogger,
    recipientId: OWNER,
    frequency: 'daily' as const,
    now: NOW,
    retentionDays: 30,
    appUrl: APP,
    ...over
  })

  test('names a document by slug when title is null or blank and counts content-change docs as 1', () => {
    for (const title of [null, '']) {
      const visible = new Map([[DOC_ID, { title, slug: 'api-docs' }]])
      const [doc] = buildDigestDocuments([carrier(DOC_ID)], visible, APP).documents
      expect(doc!.name).toBe('api-docs')
      expect(countDigestItems([doc!])).toBe(1)
    }
  })

  test('resolveDigestSince respects Last left, frequency fallbacks, retention clamp, and disabled retention', () => {
    const visit = new Date(NOW.getTime() - 3 * 60 * 60 * 1000)
    expect(resolveDigestSince(visit, 'daily', NOW, 30).getTime()).toBe(visit.getTime())
    expect(resolveDigestSince(null, 'daily', NOW, 30).getTime()).toBe(NOW.getTime() - DAY)
    expect(resolveDigestSince(null, 'weekly', NOW, 30).getTime()).toBe(NOW.getTime() - 7 * DAY)
    const stale = new Date(NOW.getTime() - 120 * DAY)
    expect(resolveDigestSince(stale, 'daily', NOW, 30).getTime()).toBe(NOW.getTime() - 30 * DAY)
    expect(resolveDigestSince(stale, 'daily', NOW, 0).getTime()).toBe(stale.getTime())
  })

  test('encodes tocId, keeps removed headings in document order, and drops chat-only headings under fit', async () => {
    const {
      documents: [ordered]
    } = await enrichDigestDocuments(
      [enrichableDoc()],
      enrichDeps({
        computeChanges: async () =>
          changesResult({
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
    )
    const rows = ordered!.content_changes!.sections!
    expect(rows.map((r) => r.text)).toEqual(['', 'Alpha', 'Beta', 'Sibling'])
    expect(rows[0]!.url).toBe(DOC_URL)
    expect(rows[1]!.url).toBe(`${DOC_URL}?id=deep+id%261`)
    expect(rows[3]!.url).toBe(DOC_URL)

    const docWithChats = enrichableDoc()
    docWithChats.channels = [
      {
        name: 'quiet',
        id: 'quiet',
        url: `${DOC_URL}?chatroom=quiet`,
        notifications: [
          {
            type: 'message',
            sender_name: 'Lena',
            message_preview: 'Only a chat here.',
            action_url: `${DOC_URL}?chatroom=quiet`,
            created_at: '2026-09-21T09:00:00.000Z'
          }
        ]
      },
      {
        name: 'moved',
        id: 'moved',
        url: `${DOC_URL}?chatroom=moved`,
        notifications: [
          {
            type: 'message',
            sender_name: 'Lena',
            message_preview: 'Moved it up.',
            action_url: `${DOC_URL}?chatroom=moved`,
            created_at: '2026-09-21T10:00:00.000Z'
          }
        ]
      }
    ]
    const {
      documents: [enriched]
    } = await enrichDigestDocuments(
      [docWithChats],
      enrichDeps({
        computeChanges: async () =>
          changesResult({
            sections: [
              section({ text: 'Quiet', tocId: 'quiet', status: 'unchanged' }),
              section({ text: 'Moved', tocId: 'moved', status: 'moved' })
            ]
          })
      })
    )
    expect(enriched!.content_changes?.sections?.map((r) => r.text)).toEqual(['Quiet', 'Moved'])
    const fitted = fitDigestDocuments(
      {
        recipientName: 'Ada',
        frequency: 'daily',
        documents: [enriched!],
        periodEnd: '2026-09-03T00:00:00.000Z'
      },
      1
    )
    expect(fitted[0]!.content_changes?.sections?.map((r) => r.text)).toEqual(['Moved'])
    expect(fitted[0]!.content_changes?.sections?.[0]!.chats).toBeUndefined()
  })

  test('tracks fromLastLeft accurately, drops unchanged blocks, merges frozen baseline_at, and forwards previousText/magnitude', async () => {
    const {
      documents: [unchanged]
    } = await enrichDigestDocuments(
      [enrichableDoc()],
      enrichDeps({ computeChanges: async () => changesResult({ changed: false, sections: [] }) })
    )
    expect(unchanged!.content_changes).toBeUndefined()

    const liveVisit = new Date(NOW.getTime() - 17 * 60 * 1000)
    const {
      documents: [withVisit]
    } = await enrichDigestDocuments(
      [enrichableDoc()],
      enrichDeps({
        computeChanges: async () =>
          changesResult({
            sections: [
              section({
                text: 'New Intro',
                previousText: 'Old Intro',
                tocId: 'intro',
                magnitude: { wordsAdded: 5, wordsRemoved: 2, blocksBefore: 2, blocksAfter: 2 }
              })
            ]
          }),
        readLastVisits: async (_r: string, ids: string[]) =>
          new Map(ids.map((id) => [id, liveVisit]))
      })
    )
    expect(withVisit!.content_changes?.fromLastLeft).toBe(true)
    expect(withVisit!.reviewChangesUrl).toBe(
      `${DOC_URL}#history?compare=since&since=${encodeURIComponent(liveVisit.toISOString())}`
    )
    expect(withVisit!.content_changes?.sections?.[0]?.previousText).toBe('Old Intro')
    expect(withVisit!.content_changes?.sections?.[0]?.magnitude).toEqual({
      wordsAdded: 5,
      wordsRemoved: 2
    })

    // Frozen baseline_at anchors the diff when live Last left is absent; newer live visit wins when present.
    const frozenAt = new Date(NOW.getTime() - 60 * 60 * 1000)
    const builtWithBaseline = buildDigestDocuments(
      [{ ...carrier(DOC_ID), baseline_at: frozenAt.toISOString() }],
      new Map([[DOC_ID, { title: 'API docs', slug: 'api-docs' }]]),
      APP
    )
    expect(builtWithBaseline.baselineByDocument.get(DOC_ID)?.toISOString()).toBe(
      frozenAt.toISOString()
    )
    const {
      documents: [fromFrozen]
    } = await enrichDigestDocuments(
      builtWithBaseline.documents,
      enrichDeps({
        baselineByDocument: builtWithBaseline.baselineByDocument,
        computeChanges: async () =>
          changesResult({ sections: [section({ text: 'Intro', tocId: 'intro' })] })
      })
    )
    expect(fromFrozen!.content_changes?.fromLastLeft).toBe(true)
    expect(fromFrozen!.content_changes?.since).toBe(frozenAt.toISOString())
    expect(fromFrozen!.reviewChangesUrl).toBe(
      `${DOC_URL}#history?compare=since&since=${encodeURIComponent(frozenAt.toISOString())}`
    )

    const {
      documents: [liveWins]
    } = await enrichDigestDocuments(
      builtWithBaseline.documents,
      enrichDeps({
        baselineByDocument: builtWithBaseline.baselineByDocument,
        readLastVisits: async (_r: string, ids: string[]) =>
          new Map(ids.map((id) => [id, liveVisit])),
        computeChanges: async () =>
          changesResult({ sections: [section({ text: 'Intro', tocId: 'intro' })] })
      })
    )
    expect(liveWins!.content_changes?.since).toBe(liveVisit.toISOString())

    const {
      documents: [clamped]
    } = await enrichDigestDocuments(
      [enrichableDoc()],
      enrichDeps({
        computeChanges: async () =>
          changesResult({ sections: [section({ text: 'Intro', tocId: 'intro' })] }),
        readLastVisits: async (_r: string, ids: string[]) =>
          new Map(ids.map((id) => [id, new Date(NOW.getTime() - 120 * DAY)]))
      })
    )
    expect(clamped!.content_changes?.fromLastLeft).toBe(false)
    expect(clamped!.content_changes?.since).toBe(new Date(NOW.getTime() - 30 * DAY).toISOString())

    const { html, text } = buildDigestEmail({
      recipientName: 'Ada',
      frequency: 'daily',
      documents: [enrichableDoc()],
      periodEnd: '2026-09-03T00:00:00.000Z'
    })
    expect(html).toContain('✏️ Changed in the last day.')
    expect(text).toContain('✏️ Changed in the last day.')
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
