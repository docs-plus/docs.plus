import { mapWithConcurrency } from '../../lib/concurrency'
import { discardEmailDlqEntry, listEmailDlqEntries, replayEmailDlqEntry } from '../../lib/email/dlq'
import { adminLogger } from '../../lib/logger'
import { maskEmail } from '../../lib/maskEmail'
import type {
  AdminReasonBody,
  AuditEmailBouncesQuery,
  AuditFailedSubsQuery,
  BulkDeleteInput,
  DeleteInactiveSubsInput,
  DisableFailedSubsInput,
  DlqJobIdParam,
  DlqQuery,
  GhostAccountsQuery,
  GhostBulkDeleteInput,
  GhostCleanupAnonymousInput,
  GhostSummaryQuery,
  MediaStorageQuery,
  StaleDocumentsQuery,
  UserIdParamInput
} from '../../schemas/admin.schema'
import type { AppContext } from '../../types/hono.types'
import { setAdminAuditMeta } from '../middleware/adminAuth'
import * as ghost from '../services/adminGhostAccounts.service'
import * as mediaStorage from '../services/adminMediaStorage.service'
import * as notificationFailures from '../services/adminNotificationFailures.service'
import * as stale from '../services/adminStaleDocuments.service'
import { getSupabaseClient } from '../utils/supabase'
import { rpcRoute, valid } from './admin-helpers'

const ANONYMOUS_CLEANUP_CONCURRENCY = 5

export const getNotificationHealth = rpcRoute({
  rpc: 'get_notification_health',
  logMsg: 'Failed to get notification health',
  errMsg: 'Failed to fetch notification health'
})

export const getPushFailureSummary = rpcRoute({
  rpc: 'get_push_failure_summary',
  fallback: [],
  logMsg: 'Failed to get push failure summary',
  errMsg: 'Failed to fetch push failure summary'
})

export const getEmailFailureSummary = rpcRoute({
  rpc: 'get_email_failure_summary',
  fallback: [],
  logMsg: 'Failed to get email failure summary',
  errMsg: 'Failed to fetch email failure summary'
})

export const getFailedPushSubscriptions = rpcRoute({
  rpc: 'get_failed_push_subscriptions',
  args: (c) => {
    const { minFailures, limit } = valid<AuditFailedSubsQuery>(c, 'query')
    return { p_min_failures: minFailures, p_limit: limit }
  },
  fallback: [],
  logMsg: 'Failed to get failed push subscriptions',
  errMsg: 'Failed to fetch failed subscriptions'
})

export const getEmailBounces = rpcRoute({
  rpc: 'get_email_bounces',
  args: (c) => {
    const { bounceType, days, limit } = valid<AuditEmailBouncesQuery>(c, 'query')
    return { p_bounce_type: bounceType ?? null, p_days: days, p_limit: limit }
  },
  fallback: [],
  logMsg: 'Failed to get email bounces',
  errMsg: 'Failed to fetch email bounces'
})

export async function getStaleDocumentsSummary(c: AppContext) {
  try {
    return c.json(await stale.getStaleSummary(c.get('prisma')))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get stale documents summary')
    return c.json({ error: 'Failed to fetch stale documents summary' }, 500)
  }
}

export async function listStaleDocuments(c: AppContext) {
  try {
    return c.json(await stale.listStale(c.get('prisma'), valid<StaleDocumentsQuery>(c, 'query')))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to list stale documents')
    return c.json({ error: 'Failed to fetch stale documents' }, 500)
  }
}

export async function bulkDeleteStaleDocuments(c: AppContext) {
  try {
    const { slugs, dryRun, reason } = valid<BulkDeleteInput>(c, 'json')
    const result = await stale.bulkDeleteStale(c.get('prisma'), slugs, dryRun)
    if (!dryRun && 'deleted' in result) {
      setAdminAuditMeta(c, {
        action: 'documents.bulk_delete_stale',
        targetType: 'document',
        count: result.deleted,
        diff: { requested: slugs.length, deleted: result.deleted, failed: result.failed },
        reason
      })
    }
    return c.json(result)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to bulk delete documents')
    return c.json({ error: 'Failed to delete documents' }, 500)
  }
}

export async function listMediaStorage(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  const result = await mediaStorage.listMediaStorage(
    supabase,
    c.get('prisma'),
    valid<MediaStorageQuery>(c, 'query')
  )
  if (result.status === 'error') {
    adminLogger.error({ err: result.message }, 'Failed to list media storage')
    return c.json({ error: 'Failed to list media storage' }, 500)
  }

  return c.json({ summary: result.summary, data: result.data, pagination: result.pagination })
}

export async function disableFailedSubscriptions(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { minFailures, errorPattern, subscriptionIds, reason } = valid<DisableFailedSubsInput>(
      c,
      'json'
    )
    const result = await notificationFailures.disableFailedSubscriptions(supabase, {
      minFailures,
      errorPattern,
      subscriptionIds: subscriptionIds ?? null
    })
    if ('error' in result) {
      adminLogger.error({ err: result.error }, 'Failed to disable subscriptions')
      return c.json({ error: 'Failed to disable subscriptions' }, 500)
    }
    setAdminAuditMeta(c, {
      action: 'push.disable_failed_subscriptions',
      targetType: 'push_subscription',
      count: result.result.disabled_count,
      diff: { minFailures, errorPattern, targeted: subscriptionIds?.length ?? null },
      reason
    })
    return c.json({ success: true, ...result.result })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to disable subscriptions')
    return c.json({ error: 'Failed to disable subscriptions' }, 500)
  }
}

export async function deleteInactiveSubscriptions(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { subscriptionIds, reason } = valid<DeleteInactiveSubsInput>(c, 'json')
    const result = await notificationFailures.deleteInactiveSubscriptions(
      supabase,
      subscriptionIds ?? null
    )
    if ('error' in result) {
      adminLogger.error({ err: result.error }, 'Failed to delete inactive subscriptions')
      return c.json({ error: 'Failed to delete inactive subscriptions' }, 500)
    }
    setAdminAuditMeta(c, {
      action: 'push.delete_inactive_subscriptions',
      targetType: 'push_subscription',
      count: result.result.deleted_count,
      diff: { targeted: subscriptionIds?.length ?? null },
      reason
    })
    return c.json({ success: true, ...result.result })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to delete inactive subscriptions')
    return c.json({ error: 'Failed to delete inactive subscriptions' }, 500)
  }
}

export async function getDeadLetterQueueContents(c: AppContext) {
  try {
    const { limit } = valid<DlqQuery>(c, 'query')
    const result = await listEmailDlqEntries(limit)
    if (!result.available) {
      return c.json({
        email: { jobs: [], count: 0 },
        error: 'Redis not configured'
      })
    }

    return c.json({
      email: {
        jobs: result.jobs,
        count: result.count
      }
    })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get DLQ contents')
    return c.json({ error: 'Failed to fetch DLQ contents' }, 500)
  }
}

async function runEmailDlqAction(
  c: AppContext,
  opts: {
    verb: 'replay' | 'discard'
    auditAction: 'email.dlq_replay' | 'email.dlq_discard'
    run: (jobId: string) => Promise<{ status: string; jobId?: string }>
  }
) {
  try {
    const { jobId } = valid<DlqJobIdParam>(c, 'param')
    const { reason } = valid<AdminReasonBody>(c, 'json')
    const outcome = await opts.run(jobId)

    if (outcome.status === 'unavailable') {
      return c.json({ error: 'Redis is not available' }, 503)
    }
    if (outcome.status === 'not-found') {
      return c.json({ error: 'Email DLQ entry not found' }, 404)
    }

    setAdminAuditMeta(c, {
      action: opts.auditAction,
      targetType: 'email_dlq_job',
      targetId: jobId,
      ...(opts.verb === 'replay' ? { diff: { replayedJobId: outcome.jobId ?? null } } : {}),
      reason
    })
    return c.json({ success: true, jobId: outcome.jobId ?? jobId })
  } catch (error) {
    adminLogger.error({ err: error }, `Failed to ${opts.verb} email DLQ job`)
    return c.json({ error: `Failed to ${opts.verb} email DLQ entry` }, 500)
  }
}

export const replayEmailDlqJob = (c: AppContext) =>
  runEmailDlqAction(c, {
    verb: 'replay',
    auditAction: 'email.dlq_replay',
    run: replayEmailDlqEntry
  })

export const discardEmailDlqJob = (c: AppContext) =>
  runEmailDlqAction(c, {
    verb: 'discard',
    auditAction: 'email.dlq_discard',
    run: discardEmailDlqEntry
  })

export async function unsuppressBouncedUser(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id: userId } = valid<UserIdParamInput>(c, 'param')
    const { reason } = valid<AdminReasonBody>(c, 'json')
    const outcome = await notificationFailures.unsuppressBouncedUser(supabase, userId)

    if (outcome.status === 'error') {
      adminLogger.error({ err: outcome.error, userId }, 'Failed to unsuppress bounced user')
      return c.json({ error: 'Failed to unsuppress user email' }, 500)
    }
    if (outcome.status === 'not_found') {
      return c.json({ error: 'User not found' }, 404)
    }

    setAdminAuditMeta(c, {
      action: 'email.unsuppress_bounced_user',
      targetType: 'user',
      targetId: userId,
      diff: {
        email: outcome.masked_email,
        clearedBounceInfo: outcome.cleared_bounce_info,
        previousEmailEnabled: outcome.previous_email_enabled,
        emailReenabledAt: outcome.email_reenabled_at
      },
      reason
    })
    return c.json({
      success: true,
      user_id: outcome.user_id,
      email_reenabled_at: outcome.email_reenabled_at,
      cleared_bounce_info: outcome.cleared_bounce_info
    })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to unsuppress bounced user')
    return c.json({ error: 'Failed to unsuppress user email' }, 500)
  }
}

export async function getGhostAccounts(c: AppContext) {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const query = valid<GhostAccountsQuery>(c, 'query')
    return c.json(
      await ghost.listGhostAccounts(adminAuth, {
        minAgeDays: query.minAgeDays,
        ghostType: query.ghostType ?? null,
        includeAnonymous: query.includeAnonymous,
        page: query.page,
        perPage: query.perPage
      })
    )
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get ghost accounts')
    return c.json({ error: 'Failed to fetch ghost accounts' }, 500)
  }
}

export async function getGhostAccountsSummary(c: AppContext) {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { minAgeDays } = valid<GhostSummaryQuery>(c, 'query')
    return c.json(await ghost.getGhostSummary(adminAuth, minAgeDays))
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get ghost accounts summary')
    return c.json({ error: 'Failed to fetch summary' }, 500)
  }
}

export async function getGhostDeletionImpact(c: AppContext) {
  const supabase = getSupabaseClient()
  if (!supabase) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id: userId } = valid<UserIdParamInput>(c, 'param')
    const result = await ghost.getGhostDeletionImpact(supabase, userId)
    if ('error' in result) {
      adminLogger.error({ err: result.error }, 'Failed to get deletion impact')
      return c.json({ error: 'Failed to fetch deletion impact' }, 500)
    }
    return c.json(result.impact)
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to get deletion impact')
    return c.json({ error: 'Failed to fetch deletion impact' }, 500)
  }
}

async function eraseSingleAccount(c: AppContext, mode: 'ghost' | 'owner_request') {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id: userId } = valid<UserIdParamInput>(c, 'param')
    const store = ghost.supabaseAccountStore(adminAuth, c.get('prisma'))
    const [outcome] = await ghost.eraseAccounts(store, mode, [userId])
    if (outcome.status === 'refused') return c.json({ error: outcome.reason }, 409)
    if (outcome.status === 'failed') throw outcome.error
    if (outcome.status === 'incomplete') {
      throw new Error(`Profile cleared; ${ghost.erasureFailureText(outcome)}. Retry.`)
    }
    if (mode === 'ghost') {
      setAdminAuditMeta(c, {
        action: 'ghost.delete',
        targetType: 'user',
        targetId: userId,
        diff: { strategy: outcome.status }
      })
      return outcome.status === 'soft_deleted'
        ? c.json({ success: true, strategy: 'soft_delete', reason: outcome.reason })
        : c.json({ success: true, strategy: 'hard_delete' })
    }
    setAdminAuditMeta(c, {
      action: 'user.erase',
      targetType: 'user',
      targetId: userId,
      diff: { strategy: 'soft_delete' }
    })
    return c.json({ success: true })
  } catch (error) {
    adminLogger.error(
      { err: error },
      mode === 'ghost' ? 'Failed to delete ghost account' : 'Failed to delete user account'
    )
    return c.json({ error: 'Failed to delete account' }, 500)
  }
}

/** Smart-delete one ghost account; answers 409 when gone, no longer a ghost, or an admin. */
export const deleteGhostAccount = (c: AppContext) => eraseSingleAccount(c, 'ghost')

/** Soft-deletes one account on its owner's request. Answers 409 for an unknown id or an admin. */
export const deleteUserAccount = (c: AppContext) => eraseSingleAccount(c, 'owner_request')

export async function bulkDeleteGhostAccounts(c: AppContext) {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { userIds, reason } = valid<GhostBulkDeleteInput>(c, 'json')
    const store = ghost.supabaseAccountStore(adminAuth, c.get('prisma'))
    const outcomes = await ghost.eraseAccounts(store, 'ghost', userIds, { batch: true })
    const failed = outcomes.filter(ghost.isUnfinishedErasure)
    const hardDeleted = outcomes.filter((o) => o.status === 'hard_deleted').length
    const softDeleted = outcomes.filter((o) => o.status === 'soft_deleted').length

    setAdminAuditMeta(c, {
      action: 'ghost.bulk_delete',
      targetType: 'user',
      count: hardDeleted + softDeleted,
      diff: { requested: userIds.length, hardDeleted, softDeleted, failed: failed.length },
      reason
    })
    return c.json({
      success: true,
      hard_deleted: hardDeleted,
      soft_deleted: softDeleted,
      failed: failed.length,
      errors: failed.map((o) => `${o.id}: ${ghost.erasureFailureText(o)}`)
    })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to bulk delete ghost accounts')
    return c.json({ error: 'Failed to bulk delete' }, 500)
  }
}

export async function resendGhostConfirmation(c: AppContext) {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { id: userId } = valid<UserIdParamInput>(c, 'param')
    const { data, error: lookupError } = await adminAuth.auth.admin.getUserById(userId)
    if (lookupError && lookupError.status !== 404) throw lookupError
    if (lookupError || !data.user) return c.json({ error: 'User not found' }, 404)

    const authUser = data.user as ghost.AuthUser
    const ghostType = ghost.classifyGhost(authUser, 0)
    if (
      !authUser.email ||
      (ghostType !== 'unconfirmed_magic_link' && ghostType !== 'stale_unconfirmed')
    ) {
      return c.json({ error: 'User does not have a pending email confirmation' }, 409)
    }

    const { error } = await adminAuth.auth.resend({ type: 'signup', email: authUser.email })
    if (error) throw error

    setAdminAuditMeta(c, {
      action: 'ghost.resend_confirmation',
      targetType: 'user',
      targetId: userId,
      diff: { email: maskEmail(authUser.email), ghostType }
    })
    return c.json({ success: true })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to resend confirmation')
    return c.json({ error: 'Failed to resend confirmation' }, 500)
  }
}

export async function cleanupAnonymousSessions(c: AppContext) {
  const adminAuth = getSupabaseClient()
  if (!adminAuth) return c.json({ error: 'Supabase not configured' }, 500)

  try {
    const { minAgeDays, reason } = valid<GhostCleanupAnonymousInput>(c, 'json')
    const { ids, totalMatching } = await ghost.fetchStaleAnonymousIds(adminAuth, minAgeDays, 50)

    const settled = await mapWithConcurrency(ids, ANONYMOUS_CLEANUP_CONCURRENCY, (userId) =>
      adminAuth.auth.admin.deleteUser(userId)
    )
    const results = { deleted: 0, failed: 0 }
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled' && !outcome.value.error) results.deleted++
      else results.failed++
    }

    const remaining = Math.max(0, totalMatching - ids.length)
    setAdminAuditMeta(c, {
      action: 'ghost.cleanup_anonymous',
      targetType: 'user',
      count: results.deleted,
      diff: { minAgeDays, failed: results.failed, remaining },
      reason
    })
    return c.json({ success: true, ...results, remaining })
  } catch (error) {
    adminLogger.error({ err: error }, 'Failed to cleanup anonymous sessions')
    return c.json({ error: 'Failed to cleanup' }, 500)
  }
}
