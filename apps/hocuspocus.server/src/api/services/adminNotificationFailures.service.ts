import type { Json } from '@docs.plus/supabase_back/types'

import { isRecord } from '../../lib/isRecord'
import { maskEmail } from '../../lib/maskEmail'
import type { AppSupabaseClient } from '../../lib/supabase'

export interface DisableFailedSubsParams {
  minFailures: number
  errorPattern: string
  subscriptionIds: string[] | null
}

export interface DisableFailedSubsResult {
  disabled_count: number
  subscription_ids: string[]
}

export interface DeleteInactiveSubsResult {
  deleted_count: number
}

export type UnsuppressBouncedUserResult =
  | {
      status: 'ok'
      user_id: string
      email_reenabled_at: string
      cleared_bounce_info: boolean
      previous_email_enabled: boolean
      masked_email: string | null
    }
  | { status: 'not_found' }
  | { status: 'error'; error: unknown }

export async function disableFailedSubscriptions(
  client: AppSupabaseClient,
  params: DisableFailedSubsParams
): Promise<{ error: unknown } | { result: DisableFailedSubsResult }> {
  const { data, error } = await client.rpc('disable_failed_subscriptions', {
    p_min_failures: params.minFailures,
    p_error_pattern: params.errorPattern,
    p_subscription_ids: params.subscriptionIds ?? undefined
  })
  if (error) return { error }

  const row = Array.isArray(data) ? data[0] : data
  return {
    result: {
      disabled_count: row?.disabled_count ?? 0,
      subscription_ids: row?.subscription_ids ?? []
    }
  }
}

export async function deleteInactiveSubscriptions(
  client: AppSupabaseClient,
  subscriptionIds: string[] | null
): Promise<{ error: unknown } | { result: DeleteInactiveSubsResult }> {
  const { data, error } = await client.rpc('delete_inactive_push_subscriptions', {
    p_subscription_ids: subscriptionIds ?? undefined
  })
  if (error) return { error }

  const row = Array.isArray(data) ? data[0] : data
  return {
    result: {
      deleted_count: row?.deleted_count ?? 0
    }
  }
}

/**
 * Clears email bounce suppression for a live user, matching #857's self-service
 * `reenable_email_notifications()` path (`email_enabled = true`, strip
 * `email_bounce_info`, stamp `email_reenabled_at = now()`). Keeps `email_bounces`
 * rows intact for audit history and returns `not_found` for missing or erased accounts.
 */
export async function unsuppressBouncedUser(
  client: AppSupabaseClient,
  userId: string,
  now: Date = new Date()
): Promise<UnsuppressBouncedUserResult> {
  const { data: user, error: readError } = await client
    .from('users')
    .select('id, email, deleted_at, notification_preferences')
    .eq('id', userId)
    .maybeSingle()

  if (readError) return { status: 'error', error: readError }
  if (!user || user.deleted_at !== null) return { status: 'not_found' }

  const rawPrefs = user.notification_preferences
  const currentPrefs: Record<string, Json | undefined> = isRecord(rawPrefs) ? { ...rawPrefs } : {}

  const clearedBounceInfo = 'email_bounce_info' in currentPrefs
  const previousEmailEnabled = currentPrefs.email_enabled === true
  delete currentPrefs.email_bounce_info
  currentPrefs.email_enabled = true

  const reenabledAt = now.toISOString()

  const { data: updated, error: updateError } = await client
    .from('users')
    .update({
      notification_preferences: currentPrefs,
      email_reenabled_at: reenabledAt
    })
    .eq('id', userId)
    .is('deleted_at', null)
    .select('id, email_reenabled_at')
    .maybeSingle()

  if (updateError) return { status: 'error', error: updateError }
  if (!updated) return { status: 'not_found' }

  return {
    status: 'ok',
    user_id: userId,
    email_reenabled_at: updated.email_reenabled_at ?? reenabledAt,
    cleared_bounce_info: clearedBounceInfo,
    previous_email_enabled: previousEmailEnabled,
    masked_email: typeof user.email === 'string' && user.email ? maskEmail(user.email) : null
  }
}

export async function listRecentPushActivity(supabase: AppSupabaseClient, limit: number) {
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('id, user_id, device_name, platform, is_active, failed_count, last_used_at, created_at')
    .not('last_used_at', 'is', null)
    .order('last_used_at', { ascending: false })
    .limit(limit)

  if (error) throw error
  const rows = data ?? []
  const userIds = [...new Set(rows.map((r) => r.user_id).filter(Boolean) as string[])]

  const userMap = new Map<
    string,
    { username: string | null; email: string | null; full_name: string | null }
  >()
  if (userIds.length > 0) {
    const { data: userRows } = await supabase
      .from('users')
      .select('id, username, email, full_name')
      .in('id', userIds)
    for (const u of userRows ?? []) {
      userMap.set(u.id, { username: u.username, email: u.email, full_name: u.full_name })
    }
  }

  return rows.map((r) => {
    const u = r.user_id ? userMap.get(r.user_id) : null
    return {
      id: r.id,
      user_id: r.user_id,
      username: u?.username ?? null,
      email: u?.email ?? null,
      full_name: u?.full_name ?? null,
      device_name: r.device_name,
      platform: r.platform,
      is_active: r.is_active,
      failed_count: r.failed_count,
      last_used_at: r.last_used_at,
      created_at: r.created_at
    }
  })
}
