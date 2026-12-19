import type { PostgrestResponse } from '@supabase/supabase-js'
import type { Database, TNotification } from '@types'
import { supabaseClient } from '@utils/supabase'

type TUnreadNotifPaginated = {
  workspaceId?: string | null
  type?: Database['public']['Enums']['notification_category'] | null
  page: number
  size: number
}

export const getUnreadNotificationsPaginated = async (
  arg: TUnreadNotifPaginated
): Promise<PostgrestResponse<TNotification>> => {
  return supabaseClient
    .rpc('get_unread_notifications_paginated', {
      _workspace_id: arg.workspaceId || undefined,
      _type: arg.type || undefined,
      _page: arg.page,
      _page_size: arg.size
    })
    .overrideTypes<TNotification[], { merge: false }>()
}
