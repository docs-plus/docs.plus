/** Pure workspace setup, channel/member rows, and companion chat fixture builders. */

import crypto from 'node:crypto'

import { buildContentChangeRpcParams, padLink } from '../../src/lib/padLink'
import type { ScriptTuple } from './chat-scripts'
import { HEADING_CHANNEL_SPECS, HEADING_IDS, HOUR_MS, MINUTE_MS, SECTION_TITLES } from './constants'
import type {
  BuildWorkspaceSetupInput,
  ChannelMessageOp,
  ChannelOpsGroup,
  CompanionChatFixture,
  MessageMediaPayload,
  MessageReactions,
  PersonaUser,
  SeedChannelKey,
  SeedDocumentResult,
  SeedMessageInsertRow,
  SeedPersonas,
  WorkspaceSetupFixture
} from './types'

export const escapeHtml = (input: string): string =>
  input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export const pHtml = (value: string): string => `<p>${escapeHtml(value)}</p>`

export const linkHtml = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`

export const mentionSpan = (user: PersonaUser): string =>
  `<span data-type="mention" data-id="${user.id}" data-label="${escapeHtml(user.username)}">@${escapeHtml(user.username)}</span>`

export const everyoneSpan = (): string =>
  '<span data-type="mention" data-id="everyone" data-label="everyone">@everyone</span>'

export const reactionEntry = (userId: string, at: Date) => ({
  user_id: userId,
  created_at: at.toISOString()
})

export interface MessageRowInput {
  id?: string
  channelId: string
  userId: string
  content: string
  html?: string | null
  type?: SeedMessageInsertRow['type']
  medias?: MessageMediaPayload[] | null
  metadata?: Record<string, unknown> | null
  reactions?: MessageReactions | null
  replyToMessageId?: string | null
  createdAt: Date
}

export type MessageRowSpec = Omit<MessageRowInput, 'channelId'>
export type ChannelOpInput = ChannelMessageOp | SeedMessageInsertRow | MessageRowSpec

export const buildMessageRow = (input: MessageRowInput): SeedMessageInsertRow => ({
  id: input.id ?? crypto.randomUUID(),
  channel_id: input.channelId,
  user_id: input.userId,
  content: input.content,
  html: input.html !== undefined ? input.html : input.content ? pHtml(input.content) : null,
  type: input.type ?? 'text',
  medias: input.medias ?? null,
  metadata: input.metadata ?? null,
  reactions: input.reactions ?? null,
  reply_to_message_id: input.replyToMessageId ?? null,
  created_at: input.createdAt.toISOString(),
  updated_at: input.createdAt.toISOString()
})

const isChannelOp = (item: ChannelOpInput): item is ChannelMessageOp => 'kind' in item
const isMessageRow = (item: ChannelOpInput): item is SeedMessageInsertRow => 'channel_id' in item

export const channelOps = (
  channelKey: SeedChannelKey,
  channelId: string,
  ...items: ChannelOpInput[]
): ChannelOpsGroup => ({
  channelKey,
  channelId,
  ops: items.map((item) =>
    isChannelOp(item)
      ? item
      : { kind: 'insert', row: isMessageRow(item) ? item : buildMessageRow({ channelId, ...item }) }
  )
})

export const buildBulkMessages = (
  channelId: string,
  personas: SeedPersonas,
  nowMs: number,
  script: readonly ScriptTuple[]
): SeedMessageInsertRow[] =>
  script.map(([authorKey, offsetMin, content]) =>
    buildMessageRow({
      channelId,
      userId: personas[authorKey].id,
      content,
      createdAt: new Date(nowMs - offsetMin * MINUTE_MS)
    })
  )

export const countInsertedMessages = (groups: readonly ChannelOpsGroup[]): number =>
  groups.reduce(
    (sum, group) =>
      sum +
      group.ops.reduce(
        (inner, op) =>
          inner + (op.kind === 'insert' ? 1 : op.kind === 'bulk-insert' ? op.rows.length : 0),
        0
      ),
    0
  )

/** Builds workspace, access mirror, all 15 channels, member rows, and title-rename metadata. */
export const buildWorkspaceSetup = (input: BuildWorkspaceSetupInput): WorkspaceSetupFixture => {
  const { documentId, title, previousTitle, lastLeftAt, personas, now, channelIds } = input
  const nowMs = now.getTime()
  const { reviewer, maya, devon, priya, samir, clara, omar } = personas
  const allMembers = [reviewer, maya, devon, priya, samir, clara, omar]
  const activeChatMembers = [reviewer, maya, devon, priya, samir, clara]

  const workspaceCreatedAt = new Date(nowMs - 54 * HOUR_MS)
  const headingCreatedAt = new Date(nowMs - 53 * HOUR_MS).toISOString()
  const workspaceChannelSlug = `c${documentId.toLowerCase().replace(/[^a-z0-9]/g, '')}`

  const headingChannels = HEADING_CHANNEL_SPECS.map((spec) => ({
    id: channelIds[spec.key],
    workspace_id: documentId,
    heading_id: HEADING_IDS[spec.key],
    slug: spec.slug,
    name: (spec.name ?? SECTION_TITLES[spec.key]).slice(0, 100),
    created_by: personas[spec.createdBy].id,
    type: 'PUBLIC' as const,
    created_at: headingCreatedAt
  }))

  const allChannelEntries: Array<{
    id: string
    reviewerState: 'ALL' | 'MENTIONS' | 'MUTED'
    muted: boolean
  }> = [
    { id: documentId, reviewerState: 'MENTIONS', muted: false },
    ...HEADING_CHANNEL_SPECS.map((spec) => ({
      id: channelIds[spec.key],
      reviewerState: spec.reviewerNotifState ?? 'MENTIONS',
      muted: spec.reviewerMuted ?? false
    }))
  ]

  const channelMembers: WorkspaceSetupFixture['channelMembers'] = []
  for (const ch of allChannelEntries) {
    for (const member of activeChatMembers) {
      const isReviewer = member.id === reviewer.id
      channelMembers.push({
        channel_id: ch.id,
        member_id: member.id,
        notif_state: isReviewer ? ch.reviewerState : 'MENTIONS',
        mute_in_app_notifications: isReviewer ? ch.muted : false,
        channel_member_role: isReviewer ? 'ADMIN' : 'MEMBER',
        unread_message_count: 0,
        last_read_seq: 0,
        joined_at: workspaceCreatedAt.toISOString()
      })
    }
  }

  return {
    workspaceRow: {
      id: documentId,
      name: title.slice(0, 100),
      slug: documentId.toLowerCase(),
      description: 'Local review workspace for Q4 Release Launch Playbook',
      created_by: reviewer.id,
      created_at: workspaceCreatedAt.toISOString()
    },
    workspaceAccessMirror: { documentId, isPrivate: false, ownerId: reviewer.id, isDeleted: false },
    workspaceChannelRow: {
      id: documentId,
      workspace_id: documentId,
      heading_id: documentId,
      slug: workspaceChannelSlug,
      name: title.slice(0, 100),
      created_by: reviewer.id,
      description: 'Workspace-wide discussion for Q4 Release Launch Playbook',
      type: 'PUBLIC',
      created_at: workspaceCreatedAt.toISOString()
    },
    workspaceMembers: allMembers.map((member, idx) => {
      const followState =
        member.id === samir.id ? 'muted' : member.id === omar.id ? 'none' : 'following'
      return {
        workspace_id: documentId,
        member_id: member.id,
        follow_state: followState,
        content_email_muted_at: followState === 'muted' ? lastLeftAt.toISOString() : null,
        last_connection_closed_at: member.id === reviewer.id ? lastLeftAt.toISOString() : null,
        created_at: new Date(workspaceCreatedAt.getTime() + idx * MINUTE_MS).toISOString(),
        updated_at: new Date(nowMs - (idx + 1) * 30 * MINUTE_MS).toISOString()
      }
    }),
    headingChannels,
    channelMembers,
    allChannelIds: allChannelEntries.map((entry) => entry.id),
    joinNoticeStartMs: nowMs - 53 * HOUR_MS,
    titleChangeNotice: {
      documentId,
      actorId: reviewer.id,
      titleFrom: previousTitle,
      titleTo: title
    },
    titleRenameAt: new Date(nowMs - 30 * HOUR_MS)
  }
}

/** Builds companion workspace, channel, members, cross-pad message, and content-change RPC. */
export const buildCompanionChatFixture = (
  doc: SeedDocumentResult,
  personas: SeedPersonas,
  webUrl: string,
  nowMs: number
): CompanionChatFixture => {
  const { reviewer, maya } = personas
  const companionId = doc.companionDocumentId
  const createdAt = new Date(nowMs - 26 * HOUR_MS)
  const createdIso = createdAt.toISOString()
  const messageAt = new Date(nowMs - 2 * HOUR_MS)
  const lastOpenedIso = new Date(nowMs - 25 * HOUR_MS).toISOString()
  const padBase = padLink(doc.slug, { kind: 'document' }, webUrl)

  return {
    workspaceRow: {
      id: companionId,
      name: doc.companionTitle.slice(0, 100),
      slug: companionId.toLowerCase(),
      description: 'Companion local review workspace for All docs bell & cross-pad hovercard',
      created_by: reviewer.id,
      created_at: createdIso
    },
    accessMirror: {
      documentId: companionId,
      isPrivate: false,
      ownerId: reviewer.id,
      isDeleted: false
    },
    channelRow: {
      id: companionId,
      workspace_id: companionId,
      heading_id: companionId,
      slug: `c${companionId.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      name: doc.companionTitle.slice(0, 100),
      created_by: reviewer.id,
      type: 'PUBLIC',
      created_at: createdIso
    },
    workspaceMembers: [
      {
        workspace_id: companionId,
        member_id: reviewer.id,
        follow_state: 'following',
        last_connection_closed_at: lastOpenedIso,
        created_at: createdIso,
        updated_at: lastOpenedIso
      },
      {
        workspace_id: companionId,
        member_id: maya.id,
        follow_state: 'following',
        created_at: new Date(createdAt.getTime() + MINUTE_MS).toISOString(),
        updated_at: messageAt.toISOString()
      }
    ],
    channelMembers: [
      {
        channel_id: companionId,
        member_id: reviewer.id,
        notif_state: 'MENTIONS',
        channel_member_role: 'ADMIN',
        unread_message_count: 0,
        last_read_seq: 0,
        joined_at: createdIso
      },
      {
        channel_id: companionId,
        member_id: maya.id,
        notif_state: 'MENTIONS',
        channel_member_role: 'MEMBER',
        unread_message_count: 0,
        last_read_seq: 0,
        joined_at: createdIso
      }
    ],
    message: buildMessageRow({
      channelId: companionId,
      userId: maya.id,
      content: `Logged dry-run canary metrics here — cross-linked back to ${padBase}.`,
      html: `<p>Logged dry-run canary metrics here — cross-linked back to ${linkHtml(padBase, doc.title)}.</p>`,
      createdAt: messageAt
    }),
    messageAt,
    contentChangeRpc: buildContentChangeRpcParams({
      documentId: companionId,
      slug: doc.companionSlug,
      appUrl: webUrl,
      audience: { kind: 'all' },
      contributors: [maya.id],
      actorId: maya.id,
      occupantUserIds: []
    })
  }
}
