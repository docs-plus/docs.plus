import { isRecord } from '../../lib/isRecord'
import { maskEmail } from '../../lib/maskEmail'
import type { getSupabaseClient } from '../utils/supabase'

type AdminClient = NonNullable<ReturnType<typeof getSupabaseClient>>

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
  client: AdminClient,
  params: DisableFailedSubsParams
): Promise<{ error: unknown } | { result: DisableFailedSubsResult }> {
  const { data, error } = await client.rpc('disable_failed_subscriptions', {
    p_min_failures: params.minFailures,
    p_error_pattern: params.errorPattern,
    p_subscription_ids: params.subscriptionIds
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
  client: AdminClient,
  subscriptionIds: string[] | null
): Promise<{ error: unknown } | { result: DeleteInactiveSubsResult }> {
  const { data, error } = await client.rpc('delete_inactive_push_subscriptions', {
    p_subscription_ids: subscriptionIds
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
  client: AdminClient,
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
  const currentPrefs: Record<string, unknown> = isRecord(rawPrefs) ? { ...rawPrefs } : {}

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
    email_reenabled_at: (updated.email_reenabled_at as string | null) ?? reenabledAt,
    cleared_bounce_info: clearedBounceInfo,
    previous_email_enabled: previousEmailEnabled,
    masked_email: typeof user.email === 'string' && user.email ? maskEmail(user.email) : null
  }
}
