import { describe, expect, test } from 'bun:test'
import type { Logger } from 'pino'

import type { PadLinkRow } from '../../padLink'
import { sanitizePlainText } from '../../sanitizePlainText'
import {
  buildDigestDocuments,
  decideDigestOutcome,
  type DigestRawNotification,
  enrichDigestDocuments,
  groupDigestDocuments,
  parseLastVisitStamp,
  planDigestMails,
  resolveHeadingLabel,
  visibleDigestDocuments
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
    expect(onRefused[0]?.content_changes).toBeUndefined()
    expect(onRefused[0]?.reviewChangesUrl).toBeUndefined()
    expect(onRefused[0]?.channels).toHaveLength(1)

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
    expect(onThrow[0]?.content_changes).toBeUndefined()
    expect(onThrow[0]?.reviewChangesUrl).toBeUndefined()
  })
})
