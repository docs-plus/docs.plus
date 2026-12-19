import { isAiAppProvenanceLabel } from '@docs.plus/app-trust'
import type { Logger } from 'pino'

import { parseLastVisitStamp } from '../../../lib/changeWindow'
import type { AppSupabaseClient } from '../../../lib/supabase'
import { parseCommentQuote } from '../domain/formatText'
import type { ChatStore } from '../types'

// A room list past this is not a heading list any agent can use.
const MAX_ROOMS = 1000

// PostgREST errors carry `details` with the failing row, which is chat text. Only the code leaves.
const failed = (method: keyof ChatStore, error: { code?: string }): Error =>
  new Error(`chat ${method} failed: ${error.code ?? 'unknown'}`)

// A one-to-one embed arrives as an object; older PostgREST shapes send an array.
const embedded = <T>(value: T | T[] | null | undefined): T | null =>
  Array.isArray(value) ? (value[0] ?? null) : (value ?? null)

interface MessageRow {
  seq: number
  content: string | null
  type: string | null
  created_at: string
  reply_to_message_id: string | null
  medias: unknown
  comment_kind: string | null
  comment_content: string | null
  author: { username: string | null } | { username: string | null }[] | null
}

/**
 * Service role, never the caller's token. The document gate in the tools decides access.
 * A room is keyed by (workspace_id, heading_id), so every query scopes to the document (#402).
 */
export const createChatStore = (
  supabase: AppSupabaseClient,
  logger?: Pick<Logger, 'warn'>
): ChatStore => ({
  listRooms: async (documentId) => {
    const { data, error } = await supabase
      .from('channels')
      .select('heading_id, last_activity_at, channel_message_counts(message_count)')
      .eq('workspace_id', documentId)
      .eq('type', 'PUBLIC')
      .is('deleted_at', null)
      .limit(MAX_ROOMS)
    if (error) throw failed('listRooms', error)
    return (data ?? []).map((row) => ({
      sectionId: row.heading_id,
      messageCount: embedded(row.channel_message_counts)?.message_count ?? 0,
      lastActivityAt: row.last_activity_at
    }))
  },

  findRoom: async (documentId, headingId) => {
    const { data, error } = await supabase
      .from('channels')
      .select('id')
      .eq('workspace_id', documentId)
      .eq('heading_id', headingId)
      .eq('type', 'PUBLIC')
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw failed('findRoom', error)
    return data?.id ?? null
  },

  readThread: async (documentId, channelId, { beforeSeq, limit }) => {
    let query = supabase
      .from('messages')
      .select(
        'seq, content, type, created_at, reply_to_message_id, medias, comment_kind:metadata->comment->>kind, comment_content:metadata->comment->>content, author:users!messages_user_id_fkey(username), room:channels!inner(workspace_id, type, deleted_at)'
      )
      .eq('channel_id', channelId)
      .eq('room.workspace_id', documentId)
      .eq('room.type', 'PUBLIC')
      .is('room.deleted_at', null)
      .is('deleted_at', null)
    if (beforeSeq !== undefined) query = query.lt('seq', beforeSeq)
    // One extra row tells whether an older page exists.
    const { data, error } = await query.order('seq', { ascending: false }).limit(limit + 1)
    if (error) throw failed('readThread', error)
    const rows = (data ?? []) as MessageRow[]
    return {
      hasMore: rows.length > limit,
      messages: rows
        .slice(0, limit)
        .reverse()
        .map((row) => ({
          seq: Number(row.seq),
          username: embedded(row.author)?.username ?? null,
          createdAt: row.created_at,
          content: row.content ?? '',
          type: row.type ?? 'text',
          isReply: row.reply_to_message_id !== null,
          attachmentCount: Array.isArray(row.medias) ? row.medias.length : 0,
          comment: parseCommentQuote(row.comment_kind, row.comment_content)
        }))
    }
  },

  // The webapp's first-send shape (`persistChatMessage`), so the feed and triggers treat it alike.
  postMessage: async ({ id, channelId, userId, content, html, appBrand }) => {
    const { data, error } = await supabase
      .from('messages')
      .insert({
        id,
        channel_id: channelId,
        user_id: userId,
        content,
        html,
        reply_to_message_id: null,
        metadata: { via_agent: true }
      })
      .select('seq')
      .single()
    if (error) throw failed('postMessage', error)

    // Best-effort brand provenance (#899): the chat row already committed with via_agent: true,
    // and all 5 chat read RPCs fall back to 'AI' if this insert ever fails transiently.
    const verifiedBrand = isAiAppProvenanceLabel(appBrand) ? appBrand : 'AI'
    try {
      const { error: provenanceError } = await supabase.from('message_agent_provenance').insert({
        message_id: id,
        app_brand: verifiedBrand
      })
      if (provenanceError) {
        logger?.warn(
          { code: provenanceError.code, messageId: id },
          'Failed to record message agent provenance'
        )
      }
    } catch {
      logger?.warn({ messageId: id }, 'Failed to record message agent provenance')
    }

    return { seq: Number(data.seq) }
  },

  // Mirrors `readDigestLastVisitsSingle` filters (`workspace_id`, `member_id`, `left_at is null`)
  // without importing any worker-only module. Never mutates Last left.
  readLastVisit: async (documentId, memberId) => {
    const { data, error } = await supabase
      .from('workspace_members')
      .select('last_connection_closed_at')
      .eq('workspace_id', documentId)
      .eq('member_id', memberId)
      .is('left_at', null)
      .maybeSingle()
    if (error) throw failed('readLastVisit', error)
    return parseLastVisitStamp(data?.last_connection_closed_at)
  }
})
