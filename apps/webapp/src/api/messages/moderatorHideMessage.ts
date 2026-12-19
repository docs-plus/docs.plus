import { supabaseClient } from '@utils/supabase'

/** Permanent host-moderation soft-delete (Owner or active Full access grant; refuses Owner rows). */
export const moderatorHideMessage = async (messageId: string) =>
  await supabaseClient.rpc('moderator_hide_message', { p_message_id: messageId })
