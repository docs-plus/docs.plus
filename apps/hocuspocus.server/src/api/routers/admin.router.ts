import { zValidator } from '@hono/zod-validator'
import { Hono, type MiddlewareHandler } from 'hono'

import { houseEnvelopeHook } from '../../http/envelope'
import {
  adminReasonBodySchema,
  auditEmailBouncesQuerySchema,
  auditFailedSubsQuerySchema,
  bulkDeleteSchema,
  deleteDocumentSchema,
  deleteInactiveSubsSchema,
  digestSettingsBodySchema,
  disableFailedSubsSchema,
  dlqJobIdParamSchema,
  dlqQuerySchema,
  ghostAccountsQuerySchema,
  ghostBulkDeleteSchema,
  ghostCleanupAnonymousSchema,
  ghostSummaryQuerySchema,
  listDocumentsQuerySchema,
  listUsersQuerySchema,
  mcpUsageQuerySchema,
  mediaStorageQuerySchema,
  numericIdParamSchema,
  overviewQuerySchema,
  pushActivityQuerySchema,
  setAdminRoleSchema,
  slugParamSchema,
  staleDocumentsQuerySchema,
  updateDocumentSchema,
  userIdParamSchema
} from '../../schemas/admin.schema'
import * as adminController from '../controllers/admin.controller'
import { adminAuthMiddleware, createFailClosedAdminLimiter } from '../middleware/adminAuth'

export interface AdminRouterDeps {
  authMiddleware: MiddlewareHandler
  resendConfirmationLimiter: MiddlewareHandler
  controller: typeof adminController
}

// Dedicated fail-closed rate limit for outbound confirmation emails (5 per admin per 15 min).
const defaultResendConfirmationLimiter = createFailClosedAdminLimiter({
  points: 5,
  duration: 15 * 60,
  keyPrefix: 'rl-admin-resend'
})

export function createAdminRouter(deps: Partial<AdminRouterDeps> = {}): Hono {
  const authMiddleware = deps.authMiddleware ?? adminAuthMiddleware
  const resendConfirmationLimiter =
    deps.resendConfirmationLimiter ?? defaultResendConfirmationLimiter
  const controller = deps.controller ?? adminController

  const admin = new Hono()

  admin.use('*', authMiddleware)

  // Composite domain summaries
  admin.get(
    '/overview',
    zValidator('query', overviewQuerySchema, houseEnvelopeHook),
    controller.getOverview
  )
  admin.get('/delivery/summary', controller.getDeliverySummary)

  // Push status & recent activity
  admin.get('/push/gateway', controller.getPushGatewayAdmin)
  admin.get(
    '/push/recent-activity',
    zValidator('query', pushActivityQuerySchema, houseEnvelopeHook),
    controller.getPushRecentActivity
  )

  // Digest configuration
  admin.get('/email/digest-grouping', controller.getDigestGrouping)
  admin.put(
    '/email/digest-grouping',
    zValidator('json', digestSettingsBodySchema, houseEnvelopeHook),
    controller.setDigestGrouping
  )

  // MCP connector usage
  admin.get(
    '/mcp/usage',
    zValidator('query', mcpUsageQuerySchema, houseEnvelopeHook),
    controller.getMcpUsage
  )

  // Users directory & role management (static paths before parameterized `:id`)
  admin.get(
    '/users',
    zValidator('query', listUsersQuerySchema, houseEnvelopeHook),
    controller.listUsers
  )
  admin.get('/users/connected-apps', controller.getUserConnectedApps)
  admin.get(
    '/users/:id',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    controller.getUserDetail
  )
  admin.put(
    '/users/:id/admin',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    zValidator('json', setAdminRoleSchema, houseEnvelopeHook),
    controller.setAdminRole
  )
  admin.delete(
    '/users/:id',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    controller.deleteUserAccount
  )

  // Documents & stale audit (static paths before parameterized `:id` / `:slug`)
  admin.get(
    '/documents',
    zValidator('query', listDocumentsQuerySchema, houseEnvelopeHook),
    controller.listDocuments
  )
  admin.get('/documents/stale/summary', controller.getStaleDocumentsSummary)
  admin.get(
    '/documents/stale',
    zValidator('query', staleDocumentsQuerySchema, houseEnvelopeHook),
    controller.listStaleDocuments
  )
  admin.post(
    '/documents/stale/bulk-delete',
    zValidator('json', bulkDeleteSchema, houseEnvelopeHook),
    controller.bulkDeleteStaleDocuments
  )
  admin.get(
    '/documents/:slug/detail',
    zValidator('param', slugParamSchema, houseEnvelopeHook),
    controller.getDocumentDetail
  )
  admin.patch(
    '/documents/:id',
    zValidator('param', numericIdParamSchema, houseEnvelopeHook),
    zValidator('json', updateDocumentSchema, houseEnvelopeHook),
    controller.updateDocument
  )
  admin.get(
    '/documents/:id/deletion-impact',
    zValidator('param', numericIdParamSchema, houseEnvelopeHook),
    controller.getDocumentDeletionImpact
  )
  admin.delete(
    '/documents/:id',
    zValidator('param', numericIdParamSchema, houseEnvelopeHook),
    zValidator('json', deleteDocumentSchema, houseEnvelopeHook),
    controller.deleteDocument
  )

  // Media storage audit
  admin.get(
    '/audit/media-storage',
    zValidator('query', mediaStorageQuerySchema, houseEnvelopeHook),
    controller.listMediaStorage
  )

  // Notification delivery & failure audit
  admin.get(
    '/audit/notifications/failed-subscriptions',
    zValidator('query', auditFailedSubsQuerySchema, houseEnvelopeHook),
    controller.getFailedPushSubscriptions
  )
  admin.get(
    '/audit/notifications/email-bounces',
    zValidator('query', auditEmailBouncesQuerySchema, houseEnvelopeHook),
    controller.getEmailBounces
  )
  admin.post(
    '/audit/notifications/disable-failed',
    zValidator('json', disableFailedSubsSchema, houseEnvelopeHook),
    controller.disableFailedSubscriptions
  )
  admin.post(
    '/audit/notifications/delete-inactive',
    zValidator('json', deleteInactiveSubsSchema, houseEnvelopeHook),
    controller.deleteInactiveSubscriptions
  )
  admin.get(
    '/audit/notifications/dlq',
    zValidator('query', dlqQuerySchema, houseEnvelopeHook),
    controller.getDeadLetterQueueContents
  )
  admin.post(
    '/audit/notifications/dlq/email/:jobId/replay',
    zValidator('param', dlqJobIdParamSchema, houseEnvelopeHook),
    zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
    controller.replayEmailDlqJob
  )
  admin.post(
    '/audit/notifications/dlq/email/:jobId/discard',
    zValidator('param', dlqJobIdParamSchema, houseEnvelopeHook),
    zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
    controller.discardEmailDlqJob
  )
  admin.post(
    '/audit/notifications/users/:id/unsuppress-email',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
    controller.unsuppressBouncedUser
  )

  // Ghost accounts audit (static paths before parameterized `:id`)
  admin.get(
    '/audit/ghost-accounts',
    zValidator('query', ghostAccountsQuerySchema, houseEnvelopeHook),
    controller.getGhostAccounts
  )
  admin.get(
    '/audit/ghost-accounts/summary',
    zValidator('query', ghostSummaryQuerySchema, houseEnvelopeHook),
    controller.getGhostAccountsSummary
  )
  admin.post(
    '/audit/ghost-accounts/bulk-delete',
    zValidator('json', ghostBulkDeleteSchema, houseEnvelopeHook),
    controller.bulkDeleteGhostAccounts
  )
  admin.post(
    '/audit/ghost-accounts/cleanup-anonymous',
    zValidator('json', ghostCleanupAnonymousSchema, houseEnvelopeHook),
    controller.cleanupAnonymousSessions
  )
  admin.get(
    '/audit/ghost-accounts/:id/impact',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    controller.getGhostDeletionImpact
  )
  admin.delete(
    '/audit/ghost-accounts/:id',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    controller.deleteGhostAccount
  )
  admin.post(
    '/audit/ghost-accounts/:id/resend-confirmation',
    zValidator('param', userIdParamSchema, houseEnvelopeHook),
    resendConfirmationLimiter,
    controller.resendGhostConfirmation
  )

  return admin
}

export default createAdminRouter()
