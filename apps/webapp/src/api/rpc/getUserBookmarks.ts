import type { PostgrestResponse } from '@supabase/supabase-js'
import type { TBookmarkWithMessage } from '@types'
import { supabaseClient } from '@utils/supabase'

type TGetUserBookmarks = {
  workspaceId?: string
  archived?: boolean
  markedAsRead?: boolean | null
  limit?: number
  offset?: number
}

export const getUserBookmarks = async ({
  workspaceId,
  archived = false,
  markedAsRead = null,
  limit = 50,
  offset = 0
}: TGetUserBookmarks): Promise<PostgrestResponse<TBookmarkWithMessage>> => {
  return supabaseClient
    .rpc('get_user_bookmarks', {
      p_workspace_id: workspaceId || undefined,
      p_archived: archived,
      p_limit: limit,
      p_offset: offset,
      p_marked_as_read: markedAsRead ?? undefined
    })
    .overrideTypes<TBookmarkWithMessage[], { merge: false }>()
}
