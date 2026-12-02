import { supabaseClient } from '@utils/supabase'

export const markNotificationAsUnread = async (notificationId: string) => {
  return supabaseClient
    .from('notifications')
    .update({ readed_at: null })
    .eq('id', notificationId)
    .throwOnError()
}
