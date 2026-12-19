import type { AiAppProvenanceLabel } from '@docs.plus/app-trust'

import type { CommentAnchorV1 } from './comment'
import { Profile } from './domain'
import type { MessageMediaItem, MessageStatus } from './message'
import { Database } from './supabase'

export type TMsgRow = Omit<Database['public']['Tables']['messages']['Row'], 'metadata'> & {
  metadata: unknown | null
  user_details: Profile | null
  is_bookmarked?: boolean
  bookmark_id?: number | null
  bookmark_created_at?: string | null
  bookmark_archived_at?: string | null
  bookmark_marked_at?: string | null
  bookmark_metadata?: unknown | null
  replied_message_details?: {
    message: TMsgRow
    /**
     * Author of the replied-to message. Nullable because the row may have been written
     * optimistically before user-presence resolved (e.g. on cold reload). It is also null
     * when the original author has been soft-deleted (`users.deleted_at`).
     */
    user: Profile | null
  }
  /** Local-only delivery state. Omitted means `sent`. */
  status?: MessageStatus
  /** Human-readable error from the last failed send attempt. */
  statusError?: string
  /** Server-masked AI provenance brand projected by the 5 chat read RPCs. */
  app_brand?: AiAppProvenanceLabel | null
}

/**
 * Render-time projection of `TMsgRow` carrying grouping flags.
 * Computed in `ItemContent` against the prev sibling; never persisted.
 */
export type TGroupedMsgRow = TMsgRow & {
  isGroupStart: boolean
  isGroupEnd: boolean
  isNewGroupById: boolean
  isOwner: boolean
}

export type TSendMessageArgs = {
  content: TMsgRow['content']
  channel_id: TMsgRow['channel_id']
  user_id: TMsgRow['user_id']
  html: TMsgRow['html']
  reply_to_message_id: TMsgRow['reply_to_message_id']
}

export type TSendCommentArgs = {
  content: TMsgRow['content']
  channel_id: TMsgRow['channel_id']
  user_id: TMsgRow['user_id']
  html: TMsgRow['html']
  comment: CommentAnchorV1
}

export type TUpdateMsgArgs = {
  content: TMsgRow['content']
  html: TMsgRow['html']
  id: TMsgRow['id']
}

export type TFToggleMessageBookmark = Database['public']['Functions']['toggle_message_bookmark']

type TUserDetails = {
  id: string
  username: string
  fullname: string
  avatar_url: string | null
  avatar_updated_at: string | null
}

type DbUserBookmarkRow = Database['public']['Functions']['get_user_bookmarks']['Returns'][number]

export type TBookmarkWithMessage = Omit<
  DbUserBookmarkRow,
  'bookmark_archived_at' | 'bookmark_marked_at' | 'bookmark_metadata' | 'user_details'
> & {
  bookmark_archived_at: string | null
  bookmark_marked_at: string | null
  bookmark_metadata: Record<string, unknown> | null
  /** Optional: `get_user_bookmarks` SQL does not project `m.medias` today. */
  message_medias?: MessageMediaItem[] | null
  user_details: TUserDetails
}
