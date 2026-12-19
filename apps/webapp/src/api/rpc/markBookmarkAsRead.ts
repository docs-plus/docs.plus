import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'

type TMarkBookmarkAsRead = {
  bookmarkId: number
  markAsRead?: boolean
}

export const markBookmarkAsRead = async ({
  bookmarkId,
  markAsRead = true
}: TMarkBookmarkAsRead): Promise<PostgrestSingleResponse<boolean>> => {
  return supabaseClient.rpc('mark_bookmark_as_read', {
    p_bookmark_id: bookmarkId,
    p_mark_as_read: markAsRead
  })
}
