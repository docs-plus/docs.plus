import { supabaseClient } from '@utils/supabase'

/**
 * Bulk-marks unread notifications for a workspace, or across all workspaces when
 * `workspaceId` is null/omitted. Emits a single `BULK_READ` broadcast.
 */
export const markAllNotificationsAsRead = async (workspaceId: string | null = null) => {
  return supabaseClient
    .rpc('mark_workspace_notifications_as_read', {
      p_workspace_id: workspaceId || undefined
    })
    .throwOnError()
}
