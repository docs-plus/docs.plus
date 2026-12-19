import type { PostgrestResponse } from '@supabase/supabase-js'
import type { TNotification } from '@types'
import { supabaseClient } from '@utils/supabase'

export const getLastReadNotification = async (
  userId: string,
  workspaceId: string | null = null
): Promise<PostgrestResponse<TNotification>> => {
  return supabaseClient
    .rpc('get_workspace_notifications', {
      p_user_id: userId || undefined,
      p_workspace_id: workspaceId || undefined,
      p_limit: 10,
      p_is_read: true
    })
    .overrideTypes<TNotification[], { merge: false }>()
    .throwOnError()
}

export const getPaginatedLastReadNotifications = async (
  userId: string,
  workspaceId: string | null = null,
  page: number = 1,
  pageSize: number = 10
): Promise<PostgrestResponse<TNotification>> => {
  const offset = Math.max(0, (page - 1) * pageSize)

  return supabaseClient
    .rpc('get_workspace_notifications', {
      p_user_id: userId || undefined,
      p_workspace_id: workspaceId || undefined,
      p_offset: offset,
      p_limit: pageSize,
      p_is_read: true
    })
    .overrideTypes<TNotification[], { merge: false }>()
    .throwOnError()
}
