import { adminLogger } from '../../lib/logger'
import type { AppContext } from '../../types/hono.types'
import * as analytics from '../services/adminAnalytics.service'
import { getSupabaseClient } from '../utils/supabase'
import { rpcRoute, valid } from './admin-helpers'

export const getViewsSummary = rpcRoute({
  rpc: 'get_document_views_summary',
  logMsg: 'Failed to get views summary',
  errMsg: 'Failed to fetch view statistics'
})

export const getViewsTrend = rpcRoute({
  rpc: 'get_document_views_trend',
  args: (c) => {
    const { slug, days } = valid<{ slug?: string; days: number }>(c, 'query')
    return { p_document_slug: slug || null, p_days: days }
  },
  fallback: [],
  logMsg: 'Failed to get views trend',
  errMsg: 'Failed to fetch trend data'
})

export const getUserLifecycleSegments = rpcRoute({
  rpc: 'get_user_lifecycle_segments',
  logMsg: 'Failed to get user lifecycle segments',
  errMsg: 'Failed to fetch lifecycle segments'
})

export const getActiveUsersSummary = rpcRoute({
  rpc: 'get_active_users_summary',
  logMsg: 'Failed to get active users summary',
  errMsg: 'Failed to fetch active users summary'
})

export const getSignupsTrend = rpcRoute({
  rpc: 'get_signups_per_day',
  args: (c) => ({ p_days: valid<{ days: number }>(c, 'query').days }),
  fallback: [],
  logMsg: 'Failed to get signups trend',
  errMsg: 'Failed to fetch signups trend'
})

export async function getTopViewedDocuments(c: AppContext) {
  try {
    const supabase = getSupabaseClient()
    if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

    const { limit, days } = valid<{ limit: number; days: number }>(c, 'query')
    const result = await analytics.getTopViewedDocuments(supabase, c.get('prisma'), limit, days)
    if ('error' in result) {
      adminLogger.error({ err: result.error }, 'Failed to get top viewed documents')
      return c.json({ error: 'Failed to fetch top documents' }, 500)
    }
    return c.json(result.data)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get top viewed documents')
    return c.json({ error: 'Failed to fetch top documents' }, 500)
  }
}
