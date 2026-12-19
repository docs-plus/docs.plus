import type { Database } from '@docs.plus/supabase_back/types'

import { adminLogger } from '../../lib/logger'
import { getServiceRoleClient } from '../../lib/supabase'
import type { AppContext } from '../../types/hono.types'

/**
 * Single typed accessor for Hono's zValidator outputs so controllers never repeat
 * `c.req.valid('query' as never) as Foo` casts across every route handler.
 */
export function valid<T>(c: AppContext, target: 'query' | 'param' | 'json'): T {
  return c.req.valid(target as never) as T
}

type PublicFunctions = Database['public']['Functions']

export interface RpcRouteConfig<Fn extends keyof PublicFunctions> {
  rpc: Fn
  args?: (c: AppContext) => PublicFunctions[Fn]['Args']
  fallback?: unknown
  logMsg: string
  errMsg: string
}

/** Wraps a service_role Supabase RPC read in consistent logging and 500 handling. */
export function rpcRoute<Fn extends keyof PublicFunctions>(config: RpcRouteConfig<Fn>) {
  return async (c: AppContext) => {
    try {
      const supabase = getServiceRoleClient()
      if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

      const rpcArgs = config.args?.(c)
      const { data, error } = await supabase.rpc(config.rpc, rpcArgs)

      if (error) {
        adminLogger.error({ err: error }, config.logMsg)
        return c.json({ error: config.errMsg }, 500)
      }
      return c.json('fallback' in config ? (data ?? config.fallback) : data)
    } catch (error) {
      adminLogger.error({ err: error }, config.logMsg)
      return c.json({ error: config.errMsg }, 500)
    }
  }
}

export function unwrapSettledRpc<T>(
  res: PromiseSettledResult<{ data: unknown; error: { message?: string } | null }>,
  section: string,
  errors: string[],
  scope: string
): T | null {
  if (res.status === 'rejected') {
    adminLogger.error({ err: res.reason, section }, `${scope} section failed`)
    errors.push(section)
    return null
  }
  if (res.value.error) {
    adminLogger.error({ err: res.value.error, section }, `${scope} RPC failed`)
    errors.push(section)
    return null
  }
  return res.value.data as T
}

export function unwrapSettledValue<T>(
  res: PromiseSettledResult<T>,
  section: string,
  errors: string[],
  scope: string
): T | null {
  if (res.status === 'fulfilled') return res.value
  adminLogger.error({ err: res.reason, section }, `${scope} section failed`)
  errors.push(section)
  return null
}

export interface RawPushQueueStats {
  queue_length: number
  oldest_message_age_seconds: number
  active_subscriptions: number
  inactive_subscriptions: number
  failed_subscriptions: number
  consumer_status: string
  messages_processed: number
  last_push_sent: string | null
}

export function mapPushQueueStats(d: RawPushQueueStats) {
  return {
    queueDepth: d.queue_length,
    oldestMessageAge: d.oldest_message_age_seconds,
    messagesProcessed: d.messages_processed,
    totalSubscriptions: d.active_subscriptions + d.inactive_subscriptions,
    activeSubscriptions: d.active_subscriptions,
    inactiveSubscriptions: d.inactive_subscriptions,
    failedSubscriptions: d.failed_subscriptions,
    lastPushSent: d.last_push_sent,
    consumerStatus: d.consumer_status
  }
}
