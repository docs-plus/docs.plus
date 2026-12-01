import { getSupabaseClient } from '../utils/supabase'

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
  subscription_ids: string[]
}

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
      deleted_count: row?.deleted_count ?? 0,
      subscription_ids: row?.subscription_ids ?? []
    }
  }
}
