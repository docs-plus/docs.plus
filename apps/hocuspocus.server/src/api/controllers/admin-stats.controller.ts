import { adminLogger } from '../../lib/logger'
import { getPushGatewayHealth } from '../../lib/push/health'
import type { ListUsersQuery, PushActivityQuery } from '../../schemas/admin.schema'
import type { AppContext } from '../../types/hono.types'
import * as users from '../services/adminUsers.service'
import { getSupabaseClient } from '../utils/supabase'
import { mapPushQueueStats, type RawPushQueueStats, rpcRoute, valid } from './admin-helpers'

export const getPlatformStats = rpcRoute({
  rpc: 'get_admin_platform_stats',
  logMsg: 'Failed to get platform stats',
  errMsg: 'Failed to fetch platform statistics'
})

export const getNotificationStatsAdmin = rpcRoute({
  rpc: 'get_admin_notification_stats',
  logMsg: 'Failed to get notification stats',
  errMsg: 'Failed to fetch notification statistics'
})

/** Answers 200 even when push is down, so the dashboard reads VAPID and sent counts from the body. */
export const getPushGatewayAdmin = async (c: AppContext) =>
  c.json(await getPushGatewayHealth(c.get('prisma')))

export async function getPushPipelineAdmin(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { data, error } = await supabase.rpc('get_push_queue_stats')
    if (error || !data) {
      adminLogger.error({ err: error }, 'get_push_queue_stats failed')
      return c.json({ error: 'Failed to fetch push pipeline statistics' }, 500)
    }
    return c.json(mapPushQueueStats(data as RawPushQueueStats))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get push pipeline stats')
    return c.json({ error: 'Failed to fetch push pipeline statistics' }, 500)
  }
}

export async function getPushRecentActivity(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  const { limit } = valid<PushActivityQuery>(c, 'query')

  try {
    const { data, error } = await supabase
      .from('push_subscriptions')
      .select(
        'id, user_id, device_name, platform, is_active, failed_count, last_used_at, created_at'
      )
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

    return c.json(
      rows.map((r) => {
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
    )
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to fetch push recent activity')
    return c.json({ error: 'Failed to fetch recent push activity' }, 500)
  }
}

export async function listUsers(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    return c.json(
      await users.listUsers(c.get('prisma'), supabase, valid<ListUsersQuery>(c, 'query'))
    )
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to list users')
    return c.json({ error: 'Failed to fetch users' }, 500)
  }
}
