import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'

import { houseEnvelopeHook } from '../../http/envelope'
import {
  adminReasonBodySchema,
  auditEmailBouncesQuerySchema,
  auditFailedSubsQuerySchema,
  bulkDeleteSchema,
  daysQuerySchema,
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
  paginationQuerySchema,
  pushActivityQuerySchema,
  setAdminRoleSchema,
  slugParamSchema,
  staleDocumentsQuerySchema,
  trendQuerySchema,
  updateDocumentSchema,
  userIdParamSchema
} from '../../schemas/admin.schema'
import * as adminController from '../controllers/admin.controller'
import { adminAuthMiddleware, createFailClosedAdminLimiter } from '../middleware/adminAuth'

const admin = new Hono()

admin.use('*', adminAuthMiddleware)

// Dedicated fail-closed rate limit for outbound confirmation emails (5 per admin per 15 min).
const resendConfirmationLimiter = createFailClosedAdminLimiter({
  points: 5,
  duration: 15 * 60,
  keyPrefix: 'rl-admin-resend'
})

// Composite domain summaries
admin.get(
  '/overview',
  zValidator('query', overviewQuerySchema, houseEnvelopeHook),
  adminController.getOverview
)
admin.get('/delivery/summary', adminController.getDeliverySummary)

// Platform & delivery stats
admin.get('/stats', adminController.getDashboardStats)
admin.get('/stats/platform', adminController.getPlatformStats)
admin.get('/stats/notifications', adminController.getNotificationStatsAdmin)
admin.get('/stats/push/pipeline', adminController.getPushPipelineAdmin)
admin.get('/push/gateway', adminController.getPushGatewayAdmin)
admin.get(
  '/push/recent-activity',
  zValidator('query', pushActivityQuerySchema, houseEnvelopeHook),
  adminController.getPushRecentActivity
)

// Digest configuration
admin.get('/email/digest-grouping', adminController.getDigestGrouping)
admin.put(
  '/email/digest-grouping',
  zValidator('json', digestSettingsBodySchema, houseEnvelopeHook),
  adminController.setDigestGrouping
)

// MCP connector usage
admin.get(
  '/mcp/usage',
  zValidator('query', mcpUsageQuerySchema, houseEnvelopeHook),
  adminController.getMcpUsage
)

// Users directory & role management
admin.get(
  '/users',
  zValidator('query', listUsersQuerySchema, houseEnvelopeHook),
  adminController.listUsers
)
admin.get('/users/admins', adminController.getAdminUserIds)
admin.get(
  '/users/:id',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  adminController.getUserDetail
)
admin.put(
  '/users/:id/admin',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  zValidator('json', setAdminRoleSchema, houseEnvelopeHook),
  adminController.setAdminRole
)
admin.delete(
  '/users/:id',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  adminController.deleteUserAccount
)

// Documents & stale audit (static paths before parameterized `:id` / `:slug`)
admin.get(
  '/documents',
  zValidator('query', listDocumentsQuerySchema, houseEnvelopeHook),
  adminController.listDocuments
)
admin.get('/documents/stale/summary', adminController.getStaleDocumentsSummary)
admin.get(
  '/documents/stale',
  zValidator('query', staleDocumentsQuerySchema, houseEnvelopeHook),
  adminController.listStaleDocuments
)
admin.post(
  '/documents/stale/bulk-delete',
  zValidator('json', bulkDeleteSchema, houseEnvelopeHook),
  adminController.bulkDeleteStaleDocuments
)
admin.get(
  '/documents/:slug/detail',
  zValidator('param', slugParamSchema, houseEnvelopeHook),
  adminController.getDocumentDetail
)
admin.patch(
  '/documents/:id',
  zValidator('param', numericIdParamSchema, houseEnvelopeHook),
  zValidator('json', updateDocumentSchema, houseEnvelopeHook),
  adminController.updateDocument
)
admin.get(
  '/documents/:id/deletion-impact',
  zValidator('param', numericIdParamSchema, houseEnvelopeHook),
  adminController.getDocumentDeletionImpact
)
admin.delete(
  '/documents/:id',
  zValidator('param', numericIdParamSchema, houseEnvelopeHook),
  zValidator('json', deleteDocumentSchema, houseEnvelopeHook),
  adminController.deleteDocument
)

// Document view & user analytics
admin.get('/stats/views', adminController.getViewsSummary)
admin.get(
  '/stats/views/top',
  zValidator('query', paginationQuerySchema, houseEnvelopeHook),
  adminController.getTopViewedDocuments
)
admin.get(
  '/stats/views/trend',
  zValidator('query', trendQuerySchema, houseEnvelopeHook),
  adminController.getViewsTrend
)
admin.get('/stats/user-lifecycle', adminController.getUserLifecycleSegments)
admin.get('/stats/active-users', adminController.getActiveUsersSummary)
admin.get(
  '/stats/signups-trend',
  zValidator('query', daysQuerySchema, houseEnvelopeHook),
  adminController.getSignupsTrend
)

// Media storage audit
admin.get(
  '/audit/media-storage',
  zValidator('query', mediaStorageQuerySchema, houseEnvelopeHook),
  adminController.listMediaStorage
)

// Notification delivery & failure audit
admin.get('/audit/notifications/health', adminController.getNotificationHealth)
admin.get('/audit/notifications/push-failures', adminController.getPushFailureSummary)
admin.get('/audit/notifications/email-failures', adminController.getEmailFailureSummary)
admin.get(
  '/audit/notifications/failed-subscriptions',
  zValidator('query', auditFailedSubsQuerySchema, houseEnvelopeHook),
  adminController.getFailedPushSubscriptions
)
admin.get(
  '/audit/notifications/email-bounces',
  zValidator('query', auditEmailBouncesQuerySchema, houseEnvelopeHook),
  adminController.getEmailBounces
)
admin.post(
  '/audit/notifications/disable-failed',
  zValidator('json', disableFailedSubsSchema, houseEnvelopeHook),
  adminController.disableFailedSubscriptions
)
admin.post(
  '/audit/notifications/delete-inactive',
  zValidator('json', deleteInactiveSubsSchema, houseEnvelopeHook),
  adminController.deleteInactiveSubscriptions
)
admin.get(
  '/audit/notifications/dlq',
  zValidator('query', dlqQuerySchema, houseEnvelopeHook),
  adminController.getDeadLetterQueueContents
)
admin.post(
  '/audit/notifications/dlq/email/:jobId/replay',
  zValidator('param', dlqJobIdParamSchema, houseEnvelopeHook),
  zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
  adminController.replayEmailDlqJob
)
admin.post(
  '/audit/notifications/dlq/email/:jobId/discard',
  zValidator('param', dlqJobIdParamSchema, houseEnvelopeHook),
  zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
  adminController.discardEmailDlqJob
)
admin.post(
  '/audit/notifications/users/:id/unsuppress-email',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  zValidator('json', adminReasonBodySchema, houseEnvelopeHook),
  adminController.unsuppressBouncedUser
)

// Ghost accounts audit (static paths before parameterized `:id`)
admin.get(
  '/audit/ghost-accounts',
  zValidator('query', ghostAccountsQuerySchema, houseEnvelopeHook),
  adminController.getGhostAccounts
)
admin.get(
  '/audit/ghost-accounts/summary',
  zValidator('query', ghostSummaryQuerySchema, houseEnvelopeHook),
  adminController.getGhostAccountsSummary
)
admin.post(
  '/audit/ghost-accounts/bulk-delete',
  zValidator('json', ghostBulkDeleteSchema, houseEnvelopeHook),
  adminController.bulkDeleteGhostAccounts
)
admin.post(
  '/audit/ghost-accounts/cleanup-anonymous',
  zValidator('json', ghostCleanupAnonymousSchema, houseEnvelopeHook),
  adminController.cleanupAnonymousSessions
)
admin.get(
  '/audit/ghost-accounts/:id/impact',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  adminController.getGhostDeletionImpact
)
admin.delete(
  '/audit/ghost-accounts/:id',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  adminController.deleteGhostAccount
)
admin.post(
  '/audit/ghost-accounts/:id/resend-confirmation',
  zValidator('param', userIdParamSchema, houseEnvelopeHook),
  resendConfirmationLimiter,
  adminController.resendGhostConfirmation
)

export default admin
