import type { SupabaseClient } from '@supabase/supabase-js'

import { parseLastVisitStamp } from '../../../lib/email/digest'
import type { ReadLastVisit } from '../types'

interface LastVisitRow {
  last_connection_closed_at: string | null
}

/**
 * Service-role reader for a member's `Last left` stamp on one document (#345).
 * Mirrors `readDigestLastVisitsSingle` filters (`workspace_id`, `member_id`,
 * `left_at is null`) without importing any worker-only module. Never mutates Last left.
 */
export const createLastVisitReader =
  (supabase: SupabaseClient): ReadLastVisit =>
  async (documentId, memberId) => {
    const { data, error } = await supabase
      .from('workspace_members')
      .select('last_connection_closed_at')
      .eq('workspace_id', documentId)
      .eq('member_id', memberId)
      .is('left_at', null)
      .maybeSingle()

    if (error) {
      throw new Error(`lastVisit read failed: ${error.code ?? 'unknown'}`)
    }
    const row = data as LastVisitRow | null
    return parseLastVisitStamp(row?.last_connection_closed_at)
  }
