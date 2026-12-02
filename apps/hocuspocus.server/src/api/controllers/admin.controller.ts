import { fail, ok } from '../../http/envelope'
import { getEmailDlqDepth } from '../../lib/email/dlq'
import {
  readDigestGrouping,
  readDigestMaxKb,
  writeDigestGrouping,
  writeDigestMaxKb
} from '../../lib/email/settings'
import { adminLogger } from '../../lib/logger'
import { readEmailUnsubscribeCounts } from '../../lib/metrics'
import { getPushGatewayHealth } from '../../lib/push'
import { getRedisClient } from '../../lib/redis'
import type {
  DeleteDocumentInput,
  DigestSettingsBody,
  ListDocumentsQuery,
  McpUsageQuery,
  NumericIdParam,
  OverviewQuery,
  SetAdminRoleInput,
  SlugParam,
  UpdateDocumentInput,
  UserIdParamInput
} from '../../schemas/admin.schema'
import type { AppContext } from '../../types/hono.types'
import { setAdminAuditMeta } from '../middleware/adminAuth'
import * as analytics from '../services/adminAnalytics.service'
import * as deliveryHealth from '../services/adminDeliveryHealth.service'
import * as mcp from '../services/adminMcp.service'
import * as stats from '../services/adminStats.service'
import * as users from '../services/adminUsers.service'
import { getSupabaseClient } from '../utils/supabase'
import { mapPushQueueStats, type RawPushQueueStats, unwrapSettledRpc, valid } from './admin-helpers'

export * from './admin-analytics.controller'
export * from './admin-audit.controller'
export * from './admin-stats.controller'

export async function getDashboardStats(c: AppContext) {
  try {
    return c.json(await stats.getDashboardStats(c.get('prisma')))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get dashboard stats')
    return c.json({ error: 'Failed to fetch statistics' }, 500)
  }
}

export async function listDocuments(c: AppContext) {
  try {
    return c.json(await stats.listDocuments(c.get('prisma'), valid<ListDocumentsQuery>(c, 'query')))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to list documents')
    return c.json({ error: 'Failed to fetch documents' }, 500)
  }
}

export async function getDocumentDetail(c: AppContext) {
  try {
    const { slug } = valid<SlugParam>(c, 'param')
    const detail = await stats.getDocumentDetail(c.get('prisma'), getSupabaseClient(), slug)
    if (!detail) return c.json({ error: 'Document not found' }, 404)
    return c.json(detail)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get document detail')
    return c.json({ error: 'Failed to fetch document detail' }, 500)
  }
}

export async function updateDocument(c: AppContext) {
  try {
    const { id } = valid<NumericIdParam>(c, 'param')
    const { isPrivate, readOnly, reason } = valid<UpdateDocumentInput>(c, 'json')

    const result = await stats.updateDocumentFlags(c.get('prisma'), id, { isPrivate, readOnly })
    if (result.status === 'not_found') return c.json({ error: 'Document not found' }, 404)
    if (result.status === 'conflict') return c.json({ error: result.message }, 409)
    if (result.status === 'mirror_unavailable') return c.json({ error: result.message }, 503)

    setAdminAuditMeta(c, {
      action: 'document.update_flags',
      targetType: 'document',
      targetId: result.document.docId,
      diff: {
        before: result.before,
        after: { isPrivate: result.document.isPrivate, readOnly: result.document.readOnly }
      },
      reason
    })
    return c.json(result.document)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to update document')
    return c.json({ error: 'Failed to update document' }, 500)
  }
}

export async function getDocumentDeletionImpact(c: AppContext) {
  try {
    const { id } = valid<NumericIdParam>(c, 'param')
    const impact = await stats.getDocumentDeletionImpact(c.get('prisma'), id)
    if (!impact) return c.json({ error: 'Document not found' }, 404)
    return c.json(impact)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get deletion impact')
    return c.json({ error: 'Failed to analyze deletion impact' }, 500)
  }
}

/** Deletes the document's whole footprint across both databases, not just the row. */
export async function deleteDocument(c: AppContext) {
  try {
    const { id } = valid<NumericIdParam>(c, 'param')
    const { confirmSlug, reason } = valid<DeleteDocumentInput>(c, 'json')

    const result = await stats.deleteDocument(c.get('prisma'), id, confirmSlug)
    if (result.status === 'not_found') return c.json({ error: 'Document not found' }, 404)
    if (result.status === 'mismatch') {
      return c.json({ error: 'Confirmation slug does not match' }, 400)
    }

    setAdminAuditMeta(c, {
      action: 'document.purge',
      targetType: 'document',
      targetId: result.deleted.slug,
      diff: { id: result.deleted.id, workspaceDeleted: result.workspaceDeleted },
      reason
    })
    return c.json({
      success: result.success,
      deleted: result.deleted,
      workspaceDeleted: result.workspaceDeleted
    })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to delete document')
    return c.json({ error: 'Failed to delete document' }, 500)
  }
}

export async function getUserDetail(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id } = valid<UserIdParamInput>(c, 'param')
    const detail = await users.getUserDetail(c.get('prisma'), supabase, id)
    if (!detail) return c.json({ error: 'User not found' }, 404)
    return c.json(detail)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to fetch user detail')
    return c.json({ error: 'Failed to fetch user detail' }, 500)
  }
}

export async function setAdminRole(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id: userId } = valid<UserIdParamInput>(c, 'param')
    const { grant, reason } = valid<SetAdminRoleInput>(c, 'json')

    const currentAdminId = c.get('userId')
    if (userId === currentAdminId) {
      return c.json({ error: 'Cannot change your own admin status' }, 403)
    }

    const result = await users.setAdminRole(supabase, userId, grant, currentAdminId)
    if (result.status === 'last_admin') {
      return c.json({ error: 'Cannot remove the last admin' }, 403)
    }
    if (result.status === 'conflict') return c.json({ error: result.message }, 409)
    if (result.status === 'error') throw new Error(result.message)

    setAdminAuditMeta(c, {
      action: grant ? 'admin.grant' : 'admin.revoke',
      targetType: 'user',
      targetId: userId,
      diff: { grant, changed: result.changed },
      reason
    })
    return c.json({ success: true, is_admin: result.is_admin, changed: result.changed })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to set admin role')
    return c.json({ error: 'Failed to update admin role' }, 500)
  }
}

export async function getAdminUserIds(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const result = await users.getAdminUserIds(supabase)
    if (result.status === 'error') throw new Error(result.message)
    return c.json(result.data)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to fetch admin user IDs')
    return c.json({ error: 'Failed to fetch admin users' }, 500)
  }
}

export async function getDigestGrouping(c: AppContext) {
  try {
    const redis = getRedisClient()
    return c.json({
      grouping: await readDigestGrouping(redis),
      maxKb: await readDigestMaxKb(redis)
    })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to read digest grouping')
    return c.json({ error: 'Failed to read digest grouping' }, 500)
  }
}

export async function setDigestGrouping(c: AppContext) {
  const { grouping, maxKb } = valid<DigestSettingsBody>(c, 'json')
  const redis = getRedisClient()
  if (!redis) return c.json({ error: 'Redis is not available' }, 503)

  try {
    const before = {
      grouping: await readDigestGrouping(redis),
      maxKb: await readDigestMaxKb(redis)
    }
    if (grouping) await writeDigestGrouping(redis, grouping)
    if (maxKb !== undefined) await writeDigestMaxKb(redis, maxKb)
    const after = {
      grouping: await readDigestGrouping(redis),
      maxKb: await readDigestMaxKb(redis)
    }
    setAdminAuditMeta(c, {
      action: 'email.update_digest_settings',
      targetType: 'config',
      targetId: 'digest-grouping',
      diff: { before, after }
    })
    return c.json(after)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to save digest grouping')
    return c.json({ error: 'Failed to save digest grouping' }, 500)
  }
}

export async function getMcpUsage(c: AppContext) {
  const { days } = valid<McpUsageQuery>(c, 'query')
  try {
    return ok(c, await mcp.getMcpUsageView(days))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to read MCP usage')
    return fail(c, 500, 'MCP_USAGE_FAILED', 'Failed to read MCP usage')
  }
}

export async function getOverview(c: AppContext) {
  const { days } = valid<OverviewQuery>(c, 'query')
  const prisma = c.get('prisma')
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  const errors: string[] = []
  const [
    docStatsRes,
    platformRes,
    viewsSummaryRes,
    topDocsRes,
    viewsTrendRes,
    signupsTrendRes,
    docCreationRes,
    activeUsersRes,
    lifecycleRes,
    mcpSummaryRes
  ] = await Promise.allSettled([
    stats.getDashboardStats(prisma),
    supabase.rpc('get_admin_platform_stats'),
    supabase.rpc('get_document_views_summary'),
    analytics.getTopViewedDocuments(supabase, prisma, 10, days),
    supabase.rpc('get_document_views_trend', { p_document_slug: null, p_days: days }),
    supabase.rpc('get_signups_per_day', { p_days: days }),
    stats.getDocumentCreationTrend(prisma, days),
    supabase.rpc('get_active_users_summary'),
    supabase.rpc('get_user_lifecycle_segments'),
    mcp.getMcpOverviewSummary(days)
  ])

  const unwrapValue = <T>(res: PromiseSettledResult<T>, section: string): T | null => {
    if (res.status === 'fulfilled') return res.value
    adminLogger.error({ err: res.reason, section }, 'Overview section failed')
    errors.push(section)
    return null
  }

  let topDocuments = null
  if (topDocsRes.status === 'fulfilled') {
    if ('error' in topDocsRes.value) {
      adminLogger.error({ err: topDocsRes.value.error }, 'Overview top documents failed')
      errors.push('topDocuments')
    } else {
      topDocuments = topDocsRes.value.data
    }
  } else {
    adminLogger.error({ err: topDocsRes.reason }, 'Overview top documents failed')
    errors.push('topDocuments')
  }

  return c.json({
    windowDays: days,
    refreshedAt: new Date().toISOString(),
    documents: unwrapValue(docStatsRes, 'documents')?.documents ?? null,
    platform: unwrapSettledRpc(platformRes, 'platform', errors, 'Overview'),
    viewsSummary: unwrapSettledRpc(viewsSummaryRes, 'viewsSummary', errors, 'Overview'),
    topDocuments,
    viewsTrend: unwrapSettledRpc(viewsTrendRes, 'viewsTrend', errors, 'Overview') ?? [],
    signupsTrend: unwrapSettledRpc(signupsTrendRes, 'signupsTrend', errors, 'Overview') ?? [],
    documentCreationTrend: unwrapValue(docCreationRes, 'documentCreationTrend') ?? [],
    activeUsers: unwrapSettledRpc(activeUsersRes, 'activeUsers', errors, 'Overview'),
    lifecycleSegments: unwrapSettledRpc(lifecycleRes, 'lifecycleSegments', errors, 'Overview'),
    mcpSummary: unwrapValue(mcpSummaryRes, 'mcpSummary'),
    errors
  })
}

export async function getDeliverySummary(c: AppContext) {
  const prisma = c.get('prisma')
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  const errors: string[] = []
  const [
    healthRes,
    pushSummaryRes,
    pushQueueRes,
    notifStatsRes,
    sentLogRes,
    pushFailuresRes,
    emailFailuresRes,
    pushGatewayRes,
    emailDlqDepthRes,
    deliveryHealthRes
  ] = await Promise.allSettled([
    supabase.rpc('get_notification_health'),
    supabase.rpc('get_push_subscription_summary'),
    supabase.rpc('get_push_queue_stats'),
    supabase.rpc('get_admin_notification_stats'),
    stats.getSentLogCounts7d(prisma),
    supabase.rpc('get_push_failure_summary'),
    supabase.rpc('get_email_failure_summary'),
    getPushGatewayHealth(prisma),
    getEmailDlqDepth(),
    deliveryHealth.getDeliveryHealth7d(supabase)
  ])

  const rawQueue = unwrapSettledRpc<RawPushQueueStats>(
    pushQueueRes,
    'pushQueue',
    errors,
    'Delivery'
  )

  const sentLog7d =
    sentLogRes.status === 'fulfilled'
      ? sentLogRes.value
      : (adminLogger.error({ err: sentLogRes.reason }, 'Delivery sent log 7d failed'),
        errors.push('sentLog7d'),
        null)

  const gateway =
    pushGatewayRes.status === 'fulfilled'
      ? pushGatewayRes.value
      : (adminLogger.error({ err: pushGatewayRes.reason }, 'Delivery push gateway health failed'),
        errors.push('pushGateway'),
        null)

  const emailDlqCount =
    emailDlqDepthRes.status === 'fulfilled'
      ? emailDlqDepthRes.value
      : (adminLogger.error({ err: emailDlqDepthRes.reason }, 'Delivery email DLQ depth failed'),
        errors.push('emailDlqCount'),
        null)

  const health7d =
    deliveryHealthRes.status === 'fulfilled'
      ? deliveryHealthRes.value
      : (adminLogger.error({ err: deliveryHealthRes.reason }, 'Delivery health 7d failed'),
        errors.push('deliveryHealth7d'),
        null)

  return c.json({
    refreshedAt: new Date().toISOString(),
    health: unwrapSettledRpc(healthRes, 'health', errors, 'Delivery'),
    pushSummary: unwrapSettledRpc(pushSummaryRes, 'pushSummary', errors, 'Delivery'),
    pushQueue: rawQueue ? mapPushQueueStats(rawQueue) : null,
    notifications: unwrapSettledRpc(notifStatsRes, 'notifications', errors, 'Delivery'),
    sentLog7d,
    pushFailures: unwrapSettledRpc(pushFailuresRes, 'pushFailures', errors, 'Delivery') ?? [],
    emailFailures: unwrapSettledRpc(emailFailuresRes, 'emailFailures', errors, 'Delivery') ?? [],
    pushGateway: gateway,
    emailDlqCount,
    deliveryHealth7d: health7d,
    optOuts: await readEmailUnsubscribeCounts(),
    errors
  })
}
