import type { PostgrestMaybeSingleResponse } from '@supabase/supabase-js'
import type { Database } from '@types'
import { supabaseClient } from '@utils/supabase'

/**
 * The column-level GRANT on `public.users` leaves out `email`, `email_reenabled_at`,
 * `notification_preferences`, `status` and `online_at` (#434), so `select('*')` fails
 * for anon and authenticated. Both `USER_PROFILE_COLUMNS` and `TUser` mirror that GRANT.
 */
export const USER_PROFILE_COLUMNS =
  'id, username, full_name, display_name, avatar_url, avatar_updated_at, profile_data, created_at, updated_at, deleted_at' as const

export type TUser = Pick<
  Database['public']['Tables']['users']['Row'],
  | 'id'
  | 'username'
  | 'full_name'
  | 'display_name'
  | 'avatar_url'
  | 'avatar_updated_at'
  | 'profile_data'
  | 'created_at'
  | 'updated_at'
  | 'deleted_at'
>

export const getUserById = async (userId: string): Promise<PostgrestMaybeSingleResponse<TUser>> => {
  // `maybeSingle()` returns `data: null` when the row is missing, instead of throwing
  // the misleading "Cannot coerce the result to a single JSON object". A local DB
  // reset that orphans a JWT is one such case. Callers must handle null.
  return supabaseClient.from('users').select(USER_PROFILE_COLUMNS).eq('id', userId).maybeSingle()
}
