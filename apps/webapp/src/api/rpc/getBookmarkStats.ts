import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'

type TGetBookmarkStats = {
  workspaceId?: string
}

type TBookmarkStats = {
  total: number
  archived: number
  active: number
  unread: number
  read: number
}

export const getBookmarkStats = async ({ workspaceId }: TGetBookmarkStats = {}): Promise<
  PostgrestSingleResponse<TBookmarkStats>
> => {
  const res = await supabaseClient.rpc('get_bookmark_stats', {
    p_workspace_id: workspaceId || undefined
  })
  if (res.error) return res
  return { ...res, data: res.data as TBookmarkStats }
}
