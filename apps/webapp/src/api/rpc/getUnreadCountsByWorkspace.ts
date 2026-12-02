import { supabaseClient } from '@utils/supabase'

import type { UnreadNotificationCounts } from './getUnreadNotificationCounts'

type RawWorkspaceCountsRow = {
  workspace_id: string
  direct_unread_count: number | string | null
  passive_unread_count: number | string | null
}

/**
 * Fetches `{ direct, passive }` unread counts keyed by workspace ID for the signed-in caller.
 * Short-circuits on an empty list without hitting Postgres.
 */
export const getUnreadCountsByWorkspace = async (
  workspaceIds: string[]
): Promise<Record<string, UnreadNotificationCounts>> => {
  const uniqueIds = Array.from(new Set(workspaceIds.filter(Boolean)))
  if (uniqueIds.length === 0) return {}

  const { data, error } = await supabaseClient.rpc('get_unread_counts_by_workspace', {
    p_workspace_ids: uniqueIds
  })

  if (error) throw error

  const counts: Record<string, UnreadNotificationCounts> = {}
  const rows = Array.isArray(data) ? (data as RawWorkspaceCountsRow[]) : []
  for (const row of rows) {
    if (!row?.workspace_id) continue
    counts[row.workspace_id] = {
      direct: Number(row.direct_unread_count ?? 0),
      passive: Number(row.passive_unread_count ?? 0)
    }
  }

  return counts
}
