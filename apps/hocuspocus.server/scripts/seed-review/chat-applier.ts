/** Batched Supabase workspace, chat timeline, notification backdate, and companion persistence. */

import type { SupabaseClient } from '@supabase/supabase-js'

import { writeDocumentAccessMirror } from '../../src/lib/documentAccessMirror'
import { postPadTitleChangeNotice } from '../../src/lib/padTitleChange'
import { MINUTE_MS } from './constants'
import { generateMagicLinks } from './personas'
import { mustData, mustMaybeData, mustOk, runConcurrent } from './supabase-ops'
import type {
  BuiltChatFixture,
  ChannelMessageOp,
  SeedChatResult,
  SeedDocumentResult,
  SeedMagicLinks,
  SeedMessageInsertRow,
  SeedPersonas,
  VerifiedLocalTargets,
  WorkspaceSetupFixture
} from './types'

const CHANNEL_CONCURRENCY = 6

interface MessageBookkeeping {
  messageCreatedAt: Map<string, Date>
  channelLastActivity: Map<string, Date>
  latestPhaseAMsg: Map<string, { id: string; seq: number }>
  peerPhaseBCursors: Map<string, Map<string, { seq: number; id: string; at: Date }>>
  insertedCount: number
}

interface UnreadNotificationRow {
  id: string
  type: string
  message_id: string | null
}

const recordInsertedRow = (
  state: MessageBookkeeping,
  reviewerId: string,
  row: SeedMessageInsertRow,
  seq: number,
  isPhaseB: boolean
): void => {
  const createdAt = new Date(row.created_at)
  state.insertedCount += 1
  state.messageCreatedAt.set(row.id, createdAt)

  const prevAt = state.channelLastActivity.get(row.channel_id)
  if (!prevAt || createdAt.getTime() > prevAt.getTime()) {
    state.channelLastActivity.set(row.channel_id, createdAt)
  }

  if (!isPhaseB) {
    const prevLatest = state.latestPhaseAMsg.get(row.channel_id)
    if (!prevLatest || seq > prevLatest.seq) {
      state.latestPhaseAMsg.set(row.channel_id, { id: row.id, seq })
    }
    return
  }

  if (row.user_id !== reviewerId) {
    let chMap = state.peerPhaseBCursors.get(row.channel_id)
    if (!chMap) {
      chMap = new Map()
      state.peerPhaseBCursors.set(row.channel_id, chMap)
    }
    const prevPeer = chMap.get(row.user_id)
    if (!prevPeer || seq > prevPeer.seq) {
      chMap.set(row.user_id, { seq, id: row.id, at: createdAt })
    }
  }
}

const executeChannelOps = async (
  supabase: SupabaseClient,
  reviewerId: string,
  channelId: string,
  ops: readonly ChannelMessageOp[],
  isPhaseB: boolean,
  state: MessageBookkeeping
): Promise<void> => {
  for (const op of ops) {
    switch (op.kind) {
      case 'insert': {
        const data = await mustData<{ id: string; seq: number }>(
          `Failed to insert message in ${channelId}`,
          supabase
            .from('messages')
            .insert(op.row)
            .select('id, seq')
            .single<{ id: string; seq: number }>()
        )
        recordInsertedRow(state, reviewerId, op.row, Number(data.seq), isPhaseB)
        break
      }
      case 'bulk-insert': {
        if (op.rows.length === 0) break
        const data = await mustData<Array<{ id: string; seq: number }>>(
          `Failed to bulk-insert ${op.rows.length} messages in ${channelId}`,
          supabase.from('messages').insert(op.rows).select('id, seq')
        )
        if (data.length !== op.rows.length) {
          throw new Error(
            `Bulk-insert in ${channelId} returned ${data.length} of ${op.rows.length} rows`
          )
        }
        const rowById = new Map(op.rows.map((r) => [r.id, r]))
        for (const returned of [...data].sort((a, b) => Number(a.seq) - Number(b.seq))) {
          const original = rowById.get(String(returned.id))
          if (!original) {
            throw new Error(`Bulk-insert returned unexpected message id ${String(returned.id)}`)
          }
          recordInsertedRow(state, reviewerId, original, Number(returned.seq), isPhaseB)
        }
        break
      }
      case 'soft-delete':
        await mustOk(
          'Failed to soft-delete seed message',
          supabase.from('messages').update({ deleted_at: op.deletedAt }).eq('id', op.messageId)
        )
        break
      case 'edit':
        await mustOk(
          'Failed to edit seed message',
          supabase
            .from('messages')
            .update({ content: op.content, html: op.html })
            .eq('id', op.messageId)
        )
        break
      case 'reaction-update':
        await mustOk(
          'Failed to update reactions on seed message',
          supabase.from('messages').update({ reactions: op.reactions }).eq('id', op.messageId)
        )
        break
    }
  }
}

const backdateUnreadNotifications = async (
  supabase: SupabaseClient,
  channelIds: readonly string[],
  resolvePatch: (notif: UnreadNotificationRow) => { created_at: string; readed_at?: string } | null
): Promise<void> => {
  const rows =
    (await mustMaybeData<UnreadNotificationRow[]>(
      'Failed to query unread notifications for backdating',
      supabase
        .from('notifications')
        .select('id, type, message_id')
        .in('channel_id', [...channelIds])
        .is('readed_at', null)
    )) ?? []

  await runConcurrent(rows, CHANNEL_CONCURRENCY, async (notif) => {
    const patch = resolvePatch(notif)
    if (!patch) return
    await mustOk(
      `Failed to backdate notification ${notif.id}`,
      supabase.from('notifications').update(patch).eq('id', notif.id)
    )
  })
}

const updateReadCursor = (
  supabase: SupabaseClient,
  channelId: string,
  cursor: { seq: number; id: string; atIso: string },
  memberId?: string
): Promise<void> => {
  let query = supabase
    .from('channel_members')
    .update({
      last_read_seq: cursor.seq,
      last_read_message_id: cursor.id,
      last_read_update_at: cursor.atIso,
      unread_message_count: 0
    })
    .eq('channel_id', channelId)
  if (memberId) query = query.eq('member_id', memberId)
  return mustOk(
    `Failed to update read cursor for ${channelId}${memberId ? `/${memberId}` : ''}`,
    query
  )
}

/** Inserts workspace members, backdates join/title notices, then upserts channel memberships. */
export const bootstrapWorkspaceMembersAndNotices = async (
  supabase: SupabaseClient,
  documentId: string,
  setup: WorkspaceSetupFixture
): Promise<void> => {
  await mustOk(
    'Failed to insert workspace_members',
    supabase.from('workspace_members').insert(setup.workspaceMembers)
  )

  const joinNoticeRows =
    (await mustMaybeData<Array<{ id: string }>>(
      'Failed to read join notices',
      supabase
        .from('messages')
        .select('id')
        .eq('channel_id', documentId)
        .eq('type', 'notification')
        .order('seq', { ascending: true })
    )) ?? []

  await runConcurrent(joinNoticeRows, CHANNEL_CONCURRENCY, async (row, i) => {
    const iso = new Date(setup.joinNoticeStartMs + i * MINUTE_MS).toISOString()
    await mustOk(
      'Failed to backdate join notice',
      supabase.from('messages').update({ created_at: iso, updated_at: iso }).eq('id', row.id)
    )
  })

  const posted = await postPadTitleChangeNotice(setup.titleChangeNotice, supabase)
  if (!posted) throw new Error('notify_document_title_change failed during seed')

  const renameIso = setup.titleRenameAt.toISOString()
  await mustOk(
    'Failed to backdate title rename notice',
    supabase
      .from('messages')
      .update({ created_at: renameIso, updated_at: renameIso })
      .eq('channel_id', documentId)
      .eq('content', 'Document renamed')
  )

  await mustOk(
    'Failed to upsert channel_members',
    supabase
      .from('channel_members')
      .upsert(setup.channelMembers, { onConflict: 'channel_id,member_id' })
  )
}

const applyCompanionWorkspace = async (
  supabase: SupabaseClient,
  companion: BuiltChatFixture['companion']
): Promise<void> => {
  const chId = companion.channelRow.id
  const wsAt = companion.workspaceRow.created_at
  const msgIso = companion.messageAt.toISOString()

  await mustOk(
    'Create companion workspace',
    supabase.from('workspaces').insert(companion.workspaceRow)
  )
  await Promise.all([
    writeDocumentAccessMirror(companion.accessMirror, supabase),
    mustOk('Create companion channel', supabase.from('channels').insert(companion.channelRow))
  ])
  await mustOk(
    'Insert companion workspace_members',
    supabase.from('workspace_members').insert(companion.workspaceMembers)
  )
  await Promise.all([
    mustOk(
      'Backdate companion join notices',
      supabase
        .from('messages')
        .update({ created_at: wsAt, updated_at: wsAt })
        .eq('channel_id', chId)
        .eq('type', 'notification')
    ),
    mustOk(
      'Upsert companion channel_members',
      supabase
        .from('channel_members')
        .upsert(companion.channelMembers, { onConflict: 'channel_id,member_id' })
    )
  ])
  await mustOk('Insert companion message', supabase.from('messages').insert(companion.message))
  await Promise.all([
    mustOk(
      'Backdate companion last_activity_at',
      supabase.from('channels').update({ last_activity_at: msgIso }).eq('id', chId)
    ),
    mustOk(
      'Companion notify_document_content_change',
      supabase.rpc('notify_document_content_change', companion.contentChangeRpc)
    )
  ])
  await mustOk(
    'Backdate companion notification',
    supabase
      .from('notifications')
      .update({ created_at: msgIso })
      .eq('channel_id', chId)
      .eq('type', 'content_change')
  )
}

/** Runs Phase A, read-cursor barrier, Phase B, pins/bookmarks, companion pad, and summary reads. */
export const applyChatTimeline = async (
  supabase: SupabaseClient,
  doc: SeedDocumentResult,
  personas: SeedPersonas,
  chatFixture: BuiltChatFixture,
  uploadedMediaPaths: string[],
  targets: VerifiedLocalTargets
): Promise<{ chatResult: SeedChatResult; magicLinks: SeedMagicLinks }> => {
  const state: MessageBookkeeping = {
    messageCreatedAt: new Map(),
    channelLastActivity: new Map(),
    latestPhaseAMsg: new Map(),
    peerPhaseBCursors: new Map(),
    insertedCount: 0
  }

  await runConcurrent(chatFixture.phaseAByChannel, CHANNEL_CONCURRENCY, (group) =>
    executeChannelOps(supabase, personas.reviewer.id, group.channelId, group.ops, false, state)
  )

  const lastLeftIso = doc.lastLeftAt.toISOString()
  await Promise.all([
    runConcurrent(chatFixture.allChannelIds, CHANNEL_CONCURRENCY, async (chId) => {
      const latest = state.latestPhaseAMsg.get(chId)
      if (latest) await updateReadCursor(supabase, chId, { ...latest, atIso: lastLeftIso })
    }),
    backdateUnreadNotifications(supabase, chatFixture.allChannelIds, (notif) => {
      const msgAt = notif.message_id
        ? state.messageCreatedAt.get(String(notif.message_id))
        : undefined
      const createdAt = msgAt ?? new Date(doc.lastLeftAt.getTime() - 30 * MINUTE_MS)
      return { created_at: createdAt.toISOString(), readed_at: lastLeftIso }
    })
  ])

  await runConcurrent(chatFixture.phaseBByChannel, CHANNEL_CONCURRENCY, (group) =>
    executeChannelOps(supabase, personas.reviewer.id, group.channelId, group.ops, true, state)
  )

  await Promise.all([
    mustOk('Insert pinned_messages', supabase.from('pinned_messages').insert(chatFixture.pins)),
    mustOk(
      'Insert message_bookmarks',
      supabase.from('message_bookmarks').insert(chatFixture.bookmarks)
    ),
    mustOk(
      'notify_document_content_change',
      supabase.rpc('notify_document_content_change', chatFixture.mainContentChangeRpc)
    )
  ])

  const peerUpdates = [...state.peerPhaseBCursors.entries()].flatMap(([chId, userMap]) =>
    [...userMap.entries()].map(([userId, cursor]) => ({ chId, userId, cursor }))
  )

  await Promise.all([
    backdateUnreadNotifications(supabase, chatFixture.allChannelIds, (notif) => {
      let targetTime: Date | undefined
      if (notif.type === 'reaction') targetTime = chatFixture.reactionAt
      else if (notif.type === 'content_change') targetTime = doc.v8CreatedAt
      else if (notif.message_id) targetTime = state.messageCreatedAt.get(String(notif.message_id))
      return targetTime ? { created_at: targetTime.toISOString() } : null
    }),
    runConcurrent(
      [...state.channelLastActivity.entries()],
      CHANNEL_CONCURRENCY,
      ([chId, latestAt]) =>
        mustOk(
          `Update last_activity_at for ${chId}`,
          supabase
            .from('channels')
            .update({ last_activity_at: latestAt.toISOString() })
            .eq('id', chId)
        )
    ),
    runConcurrent(peerUpdates, CHANNEL_CONCURRENCY, ({ chId, userId, cursor }) =>
      updateReadCursor(
        supabase,
        chId,
        { seq: cursor.seq, id: cursor.id, atIso: cursor.at.toISOString() },
        userId
      )
    ),
    applyCompanionWorkspace(supabase, chatFixture.companion)
  ])

  await mustOk('message_counter_batch_worker failed', supabase.rpc('message_counter_batch_worker'))

  const [, reviewerMemberships, reviewerUnreadNotifs, companionUnreadNotifs, magicLinks] =
    await Promise.all([
      mustOk(
        'Clear seeded email_queue rows',
        supabase
          .from('email_queue')
          .delete()
          .in('workspace_id', [doc.documentId, doc.companionDocumentId])
      ),
      mustMaybeData<Array<{ channel_id: string; unread_message_count: number | null }>>(
        'Read reviewer channel memberships',
        supabase
          .from('channel_members')
          .select('channel_id, unread_message_count')
          .in('channel_id', chatFixture.allChannelIds)
          .eq('member_id', personas.reviewer.id)
      ),
      mustMaybeData<Array<{ type: string }>>(
        'Read reviewer unread notifications',
        supabase
          .from('notifications')
          .select('type')
          .in('channel_id', chatFixture.allChannelIds)
          .eq('receiver_user_id', personas.reviewer.id)
          .is('readed_at', null)
      ),
      mustMaybeData<Array<{ id: string }>>(
        'Read companion unread notifications',
        supabase
          .from('notifications')
          .select('id')
          .eq('channel_id', doc.companionDocumentId)
          .eq('receiver_user_id', personas.reviewer.id)
          .is('readed_at', null)
      ),
      generateMagicLinks(supabase, targets.webUrl, targets.slug, personas)
    ])

  let unreadChannelsCount = 0
  let unreadMessagesTotal = 0
  for (const row of reviewerMemberships ?? []) {
    const unread = Number(row.unread_message_count ?? 0)
    if (unread > 0) {
      unreadChannelsCount += 1
      unreadMessagesTotal += unread
    }
  }

  const notificationsByType: Record<string, number> = {}
  for (const row of reviewerUnreadNotifs ?? []) {
    const key = String(row.type)
    notificationsByType[key] = (notificationsByType[key] ?? 0) + 1
  }

  return {
    magicLinks,
    chatResult: {
      channelCount: chatFixture.expectedCounts.channelCount,
      messageCount: state.insertedCount,
      paginatedChannelMessageCount: chatFixture.expectedCounts.paginatedChannelMessageCount,
      unreadChannelsCount,
      unreadMessagesTotal,
      pinnedCount: chatFixture.expectedCounts.pinnedCount,
      bookmarkCount: chatFixture.expectedCounts.bookmarkCount,
      notificationCount: (reviewerUnreadNotifs ?? []).length,
      companionNotificationCount: (companionUnreadNotifs ?? []).length,
      notificationsByType,
      uploadedMediaPaths
    }
  }
}
