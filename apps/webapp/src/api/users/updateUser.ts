import type { Database, Json, ProfileUpdate } from '@types'
import { supabaseClient } from '@utils/supabase'

export const updateUser = async (id: string, update: ProfileUpdate) => {
  const { profile_data, ...rest } = update
  const payload: Database['public']['Tables']['users']['Update'] = {
    ...rest,
    ...(profile_data !== undefined ? { profile_data: profile_data as NonNullable<Json> } : {})
  }
  return supabaseClient.from('users').update(payload).eq('id', id)
}
