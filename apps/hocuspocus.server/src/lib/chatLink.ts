/**
 * The chat link for a push click and an immediate email. SQL cannot build it:
 * `workspaces.slug` is `lower(documentId)`, and the human slug lives only in Prisma.
 * This module imports no client, so a unit test can load it without Redis.
 */
import { openableSlug, padLink, type PadLinkRow } from './padLink'

/** Where a chat message lives. `documentId` is `channels.workspace_id`, the exact-case id. */
export interface ChatSource {
  documentId: string | null
  messageId: string | null
  messageDeleted?: boolean
}

export interface ChatLinkLookups {
  /** Runs only when the payload does not name the document. Null when the row is gone. */
  readSource: () => Promise<ChatSource | null>
  /** Null when the document has no metadata row. */
  readPadRow: (documentId: string) => Promise<PadLinkRow | null>
}

interface KnownChat {
  channelId: string | null
  documentId?: string | null
  messageId?: string | null
}

/** Document, then pad row. Null when no document is found. */
async function findChat(chat: KnownChat, lookups: ChatLinkLookups) {
  const source = chat.documentId
    ? { documentId: chat.documentId, messageId: null }
    : chat.channelId
      ? await lookups.readSource()
      : null
  if (!source?.documentId) return null
  if (source.messageDeleted) return { deleted: true as const }
  return {
    deleted: false as const,
    documentId: source.documentId,
    row: await lookups.readPadRow(source.documentId),
    messageId: (chat.messageId || source.messageId) ?? undefined
  }
}

export interface ChatPushFields {
  user_id: string
  notification_id: string
  type: string
  action_url: string
  channel_id: string | null
  message_id?: string | null
}

export type PushLinkOutcome = { kind: 'link'; url: string } | { kind: 'leave-out' }
export type EmailLinkOutcome =
  | {
      kind: 'link'
      url: string
      documentId?: string
      title?: string | null
      slug?: string
      cardData?: unknown
    }
  | { kind: 'leave-out' }

/** The types a chat message writes. SQL gives them a message and a channel, but no link. */
const CHAT_NOTIFICATION_TYPES = new Set([
  'mention',
  'reply',
  'message',
  'reaction',
  'channel_event'
])

/**
 * Gates chat and `content_change` pushes with `openableSlug`. Returns `leave-out`
 * when the reader cannot open the pad or the message was deleted.
 */
async function forPush(
  payload: ChatPushFields,
  lookups: ChatLinkLookups
): Promise<PushLinkOutcome> {
  if (payload.type === 'content_change') {
    if (!payload.channel_id) return { kind: 'leave-out' }
    const row = await lookups.readPadRow(payload.channel_id)
    const slug = openableSlug(row, payload.user_id)
    if (!slug) return { kind: 'leave-out' }
    return { kind: 'link', url: payload.action_url || padLink(slug, { kind: 'document' }) }
  }

  if (!CHAT_NOTIFICATION_TYPES.has(payload.type)) {
    return { kind: 'link', url: payload.action_url }
  }

  if (!payload.channel_id || !payload.notification_id) {
    return { kind: 'leave-out' }
  }

  const chat = await findChat(
    { channelId: payload.channel_id, messageId: payload.message_id },
    lookups
  )
  if (!chat || chat.deleted) return { kind: 'leave-out' }

  const slug = openableSlug(chat.row, payload.user_id)
  if (!slug) return { kind: 'leave-out' }

  const url =
    payload.action_url ||
    padLink(slug, {
      kind: 'chat',
      linkId: payload.channel_id,
      messageId: chat.messageId
    })
  return { kind: 'link', url }
}

/** The immediate email's fields. `workspace_id` and `message_id` are absent on a row queued before #647. */
export interface ChatEmailFields {
  recipient_id: string
  channel_id?: string | null
  workspace_id?: string | null
  message_id?: string | null
}

/**
 * `link` when the reader can open the pad; `leave-out` when they cannot, so the mail
 * is skipped. A row that names no channel and no document opens Home on purpose.
 */
async function forEmail(
  fields: ChatEmailFields,
  lookups: ChatLinkLookups,
  appUrl: string
): Promise<EmailLinkOutcome> {
  const channelId = fields.channel_id || null
  const chat = await findChat(
    { channelId, documentId: fields.workspace_id, messageId: fields.message_id },
    lookups
  )
  if (!chat) {
    return channelId ? { kind: 'leave-out' } : { kind: 'link', url: `${appUrl}/` }
  }
  if (chat.deleted) return { kind: 'leave-out' }

  const slug = openableSlug(chat.row, fields.recipient_id)
  if (!slug) return { kind: 'leave-out' }

  const url = channelId
    ? padLink(slug, { kind: 'chat', linkId: channelId, messageId: chat.messageId }, appUrl)
    : padLink(slug, { kind: 'document' }, appUrl)
  return {
    kind: 'link',
    url,
    documentId: chat.documentId,
    title: chat.row?.title ?? null,
    slug,
    ...(chat.row?.cardData !== undefined ? { cardData: chat.row.cardData } : {})
  }
}

/** One lookup shape. Both push and email leave out pads the reader cannot open. */
export const chatLink = { forPush, forEmail }
