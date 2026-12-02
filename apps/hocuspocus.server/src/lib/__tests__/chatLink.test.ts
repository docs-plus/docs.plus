/**
 * Chat rows reach the push and email queues with no pad link. These pin the link the
 * consumers build, and that no chat link ever lands on Home or on a lowercased id.
 */
import { describe, expect, it } from 'bun:test'

import { chatLink, type ChatLinkLookups, type ChatPushFields } from '../chatLink'
import type { PadLinkRow } from '../padLink'

const DOC_ID = 'V6a648b3056yMseWrj1'
const APP = 'https://docs.plus'
const READER = 'reader-uuid'

const padRow = (over: Partial<PadLinkRow> = {}): PadLinkRow => ({
  documentId: DOC_ID,
  slug: 'api-docs',
  title: 'API docs',
  isPrivate: false,
  ownerId: 'owner-uuid',
  deletedAt: null,
  ...over
})

const payload = (over: Partial<ChatPushFields> = {}): ChatPushFields => ({
  user_id: READER,
  notification_id: 'notif-1',
  type: 'mention',
  action_url: '',
  channel_id: 'heading-1',
  ...over
})

const pushLookups = (
  row: PadLinkRow | null = padRow(),
  messageId: string | null = 'msg-1',
  messageDeleted = false
): ChatLinkLookups => ({
  readSource: async () => ({ messageId, documentId: DOC_ID, messageDeleted }),
  readPadRow: async (documentId) => (documentId === DOC_ID ? row : null)
})

describe('chatLink.forPush', () => {
  it('links the human slug, the chatroom and the message', async () => {
    expect(await chatLink.forPush(payload(), pushLookups())).toEqual({
      kind: 'link',
      url: '/api-docs?chatroom=heading-1&msg_id=msg-1'
    })
  })

  it('leaves out msg_id when the row names no message', async () => {
    expect(await chatLink.forPush(payload(), pushLookups(padRow(), null))).toEqual({
      kind: 'link',
      url: '/api-docs?chatroom=heading-1'
    })
  })

  it('leaves out when the document has no metadata row', async () => {
    expect(await chatLink.forPush(payload(), pushLookups(null))).toEqual({ kind: 'leave-out' })
  })

  it('gates Private and trashed pads with openableSlug', async () => {
    expect(await chatLink.forPush(payload(), pushLookups(padRow({ isPrivate: true })))).toEqual({
      kind: 'leave-out'
    })
    expect(
      await chatLink.forPush(
        payload({ user_id: 'owner-uuid' }),
        pushLookups(padRow({ isPrivate: true }))
      )
    ).toEqual({
      kind: 'link',
      url: '/api-docs?chatroom=heading-1&msg_id=msg-1'
    })
    expect(
      await chatLink.forPush(
        payload({ user_id: 'owner-uuid' }),
        pushLookups(padRow({ deletedAt: new Date() }))
      )
    ).toEqual({ kind: 'leave-out' })
  })

  it('leaves out when the linked message was soft-deleted', async () => {
    expect(await chatLink.forPush(payload(), pushLookups(padRow(), 'msg-1', true))).toEqual({
      kind: 'leave-out'
    })
  })

  it('keeps an existing action_url when the reader can open the pad', async () => {
    const own = 'https://docs.plus/api-docs'
    expect(await chatLink.forPush(payload({ action_url: own }), pushLookups())).toEqual({
      kind: 'link',
      url: own
    })
    expect(
      await chatLink.forPush(payload({ action_url: own }), pushLookups(padRow({ isPrivate: true })))
    ).toEqual({ kind: 'leave-out' })
  })

  it('gates content_change via channel_id and openableSlug', async () => {
    const row = payload({
      type: 'content_change',
      channel_id: DOC_ID,
      action_url: 'https://docs.plus/api-docs'
    })
    expect(await chatLink.forPush(row, pushLookups())).toEqual({
      kind: 'link',
      url: 'https://docs.plus/api-docs'
    })
    expect(await chatLink.forPush(row, pushLookups(padRow({ isPrivate: true })))).toEqual({
      kind: 'leave-out'
    })
    expect(
      await chatLink.forPush(
        { ...row, user_id: 'owner-uuid' },
        pushLookups(padRow({ isPrivate: true }))
      )
    ).toEqual({
      kind: 'link',
      url: 'https://docs.plus/api-docs'
    })
    expect(await chatLink.forPush({ ...row, action_url: '' }, pushLookups())).toEqual({
      kind: 'link',
      url: '/api-docs'
    })
  })

  it('passes through non-chat system_alert rows', async () => {
    const row = payload({ type: 'system_alert', channel_id: null, action_url: '/#notifications' })
    expect(await chatLink.forPush(row, pushLookups())).toEqual({
      kind: 'link',
      url: '/#notifications'
    })
  })
})

const emailLookups = (row: PadLinkRow | null = padRow()): ChatLinkLookups => ({
  readSource: async () => {
    throw new Error('the payload names the document')
  },
  readPadRow: async (documentId) => (documentId === DOC_ID ? row : null)
})

/** A row queued before #647 finds its document through the channel, which may be gone. */
const oldRowLookups = (documentId: string | null): ChatLinkLookups => ({
  readSource: async () => ({ documentId, messageId: null }),
  readPadRow: async (id) => (id === DOC_ID ? padRow() : null)
})

describe('chatLink.forEmail (#647)', () => {
  it('links the pad, the chatroom and the message, returning title, slug, and cardData', async () => {
    const cardData = { v: 1, blocks: [], outline: { title: 'API docs', titleId: 't1', items: [] } }
    const fields = {
      recipient_id: READER,
      channel_id: 'heading-1',
      workspace_id: DOC_ID,
      message_id: 'msg-1'
    }
    expect(await chatLink.forEmail(fields, emailLookups(padRow({ cardData })), APP)).toEqual({
      kind: 'link',
      url: 'https://docs.plus/api-docs?chatroom=heading-1&msg_id=msg-1',
      documentId: DOC_ID,
      title: 'API docs',
      slug: 'api-docs',
      cardData
    })
  })

  it('an old row finds its document through the channel, never ?chatroom= on Home', async () => {
    const outcome = await chatLink.forEmail(
      { recipient_id: READER, channel_id: 'heading-1' },
      oldRowLookups(DOC_ID),
      APP
    )
    expect(outcome).toEqual({
      kind: 'link',
      url: 'https://docs.plus/api-docs?chatroom=heading-1',
      documentId: DOC_ID,
      title: 'API docs',
      slug: 'api-docs'
    })
  })

  it('an old row whose channel is gone leaves out, never ?chatroom= on Home', async () => {
    const outcome = await chatLink.forEmail(
      { recipient_id: READER, channel_id: 'gone' },
      oldRowLookups(null),
      APP
    )
    expect(outcome).toEqual({ kind: 'leave-out' })
  })

  it('a Private document leaves out for a reader who is not its owner', async () => {
    const fields = { recipient_id: READER, channel_id: 'heading-1', workspace_id: DOC_ID }
    expect(await chatLink.forEmail(fields, emailLookups(padRow({ isPrivate: true })), APP)).toEqual(
      { kind: 'leave-out' }
    )
  })
})
