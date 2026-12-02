import { supabaseClient } from '@utils/supabase'

export type UnreadNotificationCounts = {
  direct: number
  passive: number
}

type RawUnreadCountsRow = {
  direct_unread_count: number | string | null
  passive_unread_count: number | string | null
}

/**
 * Fetches `{ direct, passive }` unread counts for the signed-in caller, optionally
 * scoped to one workspace. Returns `null` on error so callers never zero a live badge.
 */
export const getUnreadNotificationCounts = async (
  arg: { workspaceId?: string | null } = {}
): Promise<UnreadNotificationCounts | null> => {
  const response = await supabaseClient.rpc('get_unread_notif_counts', {
    p_workspace_id: arg.workspaceId || null
  })

  if (response.error) {
    console.error('Error fetching notification counts:', response.error)
    return null
  }

  const row = (Array.isArray(response.data) ? response.data[0] : response.data) as
    RawUnreadCountsRow | null | undefined

  return {
    direct: Number(row?.direct_unread_count ?? 0),
    passive: Number(row?.passive_unread_count ?? 0)
  }
}
