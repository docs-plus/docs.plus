import { supabaseClient } from '@utils/supabase'

/**
 * Re-enables email notifications after a hard bounce or complaint.
 * Sets `email_enabled = true`, clears `email_bounce_info`, and stamps
 * `email_reenabled_at` server-side so suppression lifts immediately.
 */
export const reenableEmailNotifications = () => supabaseClient.rpc('reenable_email_notifications')
