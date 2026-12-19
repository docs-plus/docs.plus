import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { TNotificationSummary } from '@types'
import { supabaseClient } from '@utils/supabase'

type TNotificationsSummary = {
  workspaceId?: string | null
}

export const getNotificationsSummary = async ({
  workspaceId = null
}: TNotificationsSummary = {}): Promise<PostgrestSingleResponse<TNotificationSummary>> => {
  const res = await supabaseClient.rpc('notifications_summary', {
    _workspace_id: workspaceId || undefined
  })
  if (res.error) return res
  return { ...res, data: res.data as TNotificationSummary }
}
