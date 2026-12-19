import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { supabaseClient } from '@utils/supabase'

type TArchiveBookmark = {
  bookmarkId: number
  archive?: boolean
}

export const archiveBookmark = async ({
  bookmarkId,
  archive = true
}: TArchiveBookmark): Promise<PostgrestSingleResponse<boolean>> => {
  return supabaseClient.rpc('archive_bookmark', {
    p_bookmark_id: bookmarkId,
    p_archive: archive
  })
}
