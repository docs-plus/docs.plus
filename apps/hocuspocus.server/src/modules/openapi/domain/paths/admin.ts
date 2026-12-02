import type { z } from 'zod'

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
} from '../../../../schemas/admin.schema'
import type {
  HttpMethod,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPaths,
  OpenApiResponse
} from '../../types'
import {
  envelopeOrLegacyResponse,
  envelopeResponse,
  legacyResponse,
  rateLimitedRef
} from '../components'
import { toJsonSchema, toParameters } from '../jsonSchema'

interface AdminRoute {
  path: string
  method: HttpMethod
  id: string
  summary: string
  group: string
  description?: string
  query?: z.ZodType
  body?: z.ZodType
  /** Path params the router checks with zValidator. Use `params` for unchecked ones. */
  pathSchema?: z.ZodType
  params?: OpenApiParameter[]
  /** Responses that differ from the shared map in `toOperation`. */
  extraResponses?: Record<string, OpenApiResponse>
}

/** The Email setup router has no onError, so a throw reaches the app-wide envelope handler. */
const setupInternalError = envelopeOrLegacyResponse(
  'Unhandled error (`ErrorEnvelope`), or the admin guard failed (`LegacyError`).'
)

const routes: AdminRoute[] = [
  {
    path: '/overview',
    method: 'get',
    id: 'adminGetOverview',
    summary: 'Composite overview snapshot for the selected window',
    group: 'Overview',
    description:
      'Returns live/trash document totals, platform counts, view summary, top documents, view/signup/document trends, active user counts, lifecycle segments, and MCP summary in one call.',
    query: overviewQuerySchema
  },
  {
    path: '/delivery/summary',
    method: 'get',
    id: 'adminGetDeliverySummary',
    summary: 'Composite notification delivery summary',
    group: 'Delivery',
    description:
      'Returns notification health, push subscription breakdown, push pgmq metrics, worker VAPID health, notification category counts, 7-day send logs, email DLQ depth, rolling 7-day deliverability (sent, bounce and spam complaint rates) and bell read rate, opt-out counts since this server started (per-document unfollow against global categories), and failure summaries in one call. Aggregate counts only.'
  },
  {
    path: '/stats',
    method: 'get',
    id: 'adminGetDashboardStats',
    summary: 'Document aggregate stats',
    group: 'Overview'
  },
  {
    path: '/stats/platform',
    method: 'get',
    id: 'adminGetPlatformStats',
    summary: 'Platform counts for users, channels, messages, and notifications',
    group: 'Overview'
  },
  {
    path: '/stats/notifications',
    method: 'get',
    id: 'adminGetNotificationStats',
    summary: 'Notification totals and per-category counts',
    group: 'Delivery'
  },
  {
    path: '/email/digest-grouping',
    method: 'get',
    id: 'adminGetDigestGrouping',
    summary: 'Change digest grouping and size cap',
    group: 'Delivery'
  },
  {
    path: '/email/digest-grouping',
    method: 'put',
    id: 'adminSetDigestGrouping',
    summary: 'Update change digest grouping or size cap',
    group: 'Delivery',
    description:
      'Send `grouping` (`auto`, `document`, or `aggregate`), `maxKb` (10–102 KB), or both. Stored in Redis, so returns `503` without Redis.',
    body: digestSettingsBodySchema
  },
  {
    path: '/mcp/usage',
    method: 'get',
    id: 'adminGetMcpUsage',
    summary: 'Connected app (MCP) usage and registered apps',
    group: 'MCP',
    description:
      'Calls, error rate, and masked distinct callers per UTC day, plus tool and app totals for the window. House envelope.',
    query: mcpUsageQuerySchema,
    extraResponses: {
      '500': envelopeOrLegacyResponse(
        'The usage read failed (`ErrorEnvelope`, code `MCP_USAGE_FAILED`), or the admin guard failed (`LegacyError`).'
      )
    }
  },
  {
    path: '/stats/push/pipeline',
    method: 'get',
    id: 'adminGetPushPipeline',
    summary: 'Push queue and subscription pipeline stats',
    group: 'Delivery'
  },
  {
    path: '/push/gateway',
    method: 'get',
    id: 'adminGetPushGateway',
    summary: 'Push gateway status',
    group: 'Delivery',
    description:
      'Worker VAPID readiness (from Redis with local fallback) and 1-hour push volume from `PushSentLog`. Always 200 with the status, even when push is not configured.'
  },
  {
    path: '/push/recent-activity',
    method: 'get',
    id: 'adminGetPushRecentActivity',
    summary: 'Recently active push subscriptions',
    group: 'Delivery',
    query: pushActivityQuerySchema
  },
  {
    path: '/users',
    method: 'get',
    id: 'adminListUsers',
    summary: 'List users with inline document counts, admin flags, and delivery flags',
    group: 'Users',
    query: listUsersQuerySchema
  },
  {
    path: '/users/admins',
    method: 'get',
    id: 'adminGetAdminUserIds',
    summary: 'All admin user ids',
    group: 'Users'
  },
  {
    path: '/users/{id}',
    method: 'get',
    id: 'adminGetUserDetail',
    summary: 'Single user profile, owned pads, push devices, and bounces',
    group: 'Users',
    pathSchema: userIdParamSchema
  },
  {
    path: '/users/{id}/admin',
    method: 'put',
    id: 'adminSetAdminRole',
    summary: 'Grant or revoke admin access idempotently',
    group: 'Users',
    description:
      'Refuses your own id and the last admin with `403`, and refuses erased, banned, or anonymous targets with `409`.',
    pathSchema: userIdParamSchema,
    body: setAdminRoleSchema,
    extraResponses: {
      '409': legacyResponse(
        'Target cannot receive admin access (erased, banned, anonymous, or missing).'
      )
    }
  },
  {
    path: '/users/{id}',
    method: 'delete',
    id: 'adminDeleteUserAccount',
    summary: 'Soft-delete one account',
    group: 'Users',
    description:
      'Clears the profile, removes the avatar, turns off push and email, and bans the user. Their documents stay. Answers `409` for an unknown id or an admin.',
    pathSchema: userIdParamSchema,
    extraResponses: {
      '409': legacyResponse(
        '`{ error }` names the refusal: `User not found` or `User is an admin`. Revoke admin first.'
      )
    }
  },
  {
    path: '/documents',
    method: 'get',
    id: 'adminListDocuments',
    summary: 'List live or trashed documents with version count and head size',
    group: 'Documents',
    query: listDocumentsQuerySchema
  },
  {
    path: '/documents/stale/summary',
    method: 'get',
    id: 'adminGetStaleDocumentsSummary',
    summary: 'Stale documents summary',
    group: 'Documents'
  },
  {
    path: '/documents/stale',
    method: 'get',
    id: 'adminListStaleDocuments',
    summary: 'List stale documents (hard 7-day minimum age)',
    group: 'Documents',
    query: staleDocumentsQuerySchema
  },
  {
    path: '/documents/stale/bulk-delete',
    method: 'post',
    id: 'adminBulkDeleteStaleDocuments',
    summary: 'Dry-run or bulk purge stale documents',
    group: 'Documents',
    body: bulkDeleteSchema
  },
  {
    path: '/documents/{slug}/detail',
    method: 'get',
    id: 'adminGetDocumentDetail',
    summary: 'Single document metadata, save triggers, chat footprint, and views',
    group: 'Documents',
    pathSchema: slugParamSchema
  },
  {
    path: '/documents/{id}',
    method: 'patch',
    id: 'adminUpdateDocument',
    summary: 'Update document access flags without bumping updatedAt',
    group: 'Documents',
    description:
      'Turning Invite only (`isPrivate`) on clears `readOnly`. Refuses ownerless or trashed pads with `409`. Returns `503` if access mirror sync fails.',
    pathSchema: numericIdParamSchema,
    body: updateDocumentSchema,
    extraResponses: {
      '404': legacyResponse('Document not found.'),
      '409': legacyResponse('Cannot lock an ownerless or trashed document.')
    }
  },
  {
    path: '/documents/{id}',
    method: 'delete',
    id: 'adminDeleteDocument',
    summary: 'Permanently purge a document and its workspace footprint',
    description: 'Requires `confirmSlug` matching the pad slug.',
    group: 'Documents',
    pathSchema: numericIdParamSchema,
    body: deleteDocumentSchema
  },
  {
    path: '/documents/{id}/deletion-impact',
    method: 'get',
    id: 'adminGetDocumentDeletionImpact',
    summary: 'Preview the deletion cascade for one document',
    group: 'Documents',
    pathSchema: numericIdParamSchema
  },
  {
    path: '/stats/views',
    method: 'get',
    id: 'adminGetViewsSummary',
    summary: 'Overall document view summary (aligned UTC windows)',
    group: 'Overview'
  },
  {
    path: '/stats/views/top',
    method: 'get',
    id: 'adminGetTopViewedDocuments',
    summary: 'Top viewed documents',
    group: 'Overview',
    query: paginationQuerySchema
  },
  {
    path: '/stats/views/trend',
    method: 'get',
    id: 'adminGetViewsTrend',
    summary: 'Daily view trend series',
    group: 'Overview',
    query: trendQuerySchema
  },
  {
    path: '/stats/user-lifecycle',
    method: 'get',
    id: 'adminGetUserLifecycleSegments',
    summary: 'User lifecycle segments',
    group: 'Overview'
  },
  {
    path: '/stats/active-users',
    method: 'get',
    id: 'adminGetActiveUsersSummary',
    summary: 'Direct 7d and 30d active chatter, reader, and seen-recently counts',
    group: 'Overview'
  },
  {
    path: '/stats/signups-trend',
    method: 'get',
    id: 'adminGetSignupsTrend',
    summary: 'Daily signups trend',
    group: 'Overview',
    query: daysQuerySchema
  },
  {
    path: '/audit/media-storage',
    method: 'get',
    id: 'adminListMediaStorage',
    summary: 'Paginated per-workspace chat media usage enriched with pad slugs',
    group: 'Documents',
    query: mediaStorageQuerySchema
  },
  {
    path: '/audit/notifications/health',
    method: 'get',
    id: 'adminGetNotificationHealth',
    summary: 'Combined push and email delivery health metrics',
    group: 'Delivery'
  },
  {
    path: '/audit/notifications/push-failures',
    method: 'get',
    id: 'adminGetPushFailureSummary',
    summary: 'Push failure breakdown by error category and platform',
    group: 'Delivery'
  },
  {
    path: '/audit/notifications/email-failures',
    method: 'get',
    id: 'adminGetEmailFailureSummary',
    summary: 'Email failure and bounce breakdown',
    group: 'Delivery'
  },
  {
    path: '/audit/notifications/failed-subscriptions',
    method: 'get',
    id: 'adminGetFailedPushSubscriptions',
    summary: 'Failed or error-bearing push subscriptions',
    group: 'Delivery',
    query: auditFailedSubsQuerySchema
  },
  {
    path: '/audit/notifications/email-bounces',
    method: 'get',
    id: 'adminGetEmailBounces',
    summary: 'Email bounce log',
    group: 'Delivery',
    query: auditEmailBouncesQuerySchema
  },
  {
    path: '/audit/notifications/disable-failed',
    method: 'post',
    id: 'adminDisableFailedSubscriptions',
    summary: 'Disable repeatedly failing active push subscriptions',
    group: 'Delivery',
    body: disableFailedSubsSchema
  },
  {
    path: '/audit/notifications/delete-inactive',
    method: 'post',
    id: 'adminDeleteInactiveSubscriptions',
    summary: 'Remove inactive push subscription rows',
    group: 'Delivery',
    body: deleteInactiveSubsSchema
  },
  {
    path: '/audit/notifications/dlq',
    method: 'get',
    id: 'adminGetDeadLetterQueue',
    summary: 'BullMQ dead-letter queue summary for email',
    group: 'Delivery',
    description:
      'Summarizes parked email DLQ jobs across waiting, delayed, and prioritized states with masked email addresses. Never returns raw job payloads.',
    query: dlqQuerySchema
  },
  {
    path: '/audit/notifications/dlq/email/{jobId}/replay',
    method: 'post',
    id: 'adminReplayEmailDlqJob',
    summary: 'Replay one email dead-letter queue entry',
    group: 'Delivery',
    description:
      'Removes any failed original job in the email queue, re-enqueues with the original job ID, and removes the DLQ entry. Audited via Loki.',
    pathSchema: dlqJobIdParamSchema,
    body: adminReasonBodySchema,
    extraResponses: {
      '404': legacyResponse('Email DLQ entry not found.')
    }
  },
  {
    path: '/audit/notifications/dlq/email/{jobId}/discard',
    method: 'post',
    id: 'adminDiscardEmailDlqJob',
    summary: 'Discard one email dead-letter queue entry',
    group: 'Delivery',
    description:
      'Permanently removes a parked entry from the email dead-letter queue without resending. Audited via Loki.',
    pathSchema: dlqJobIdParamSchema,
    body: adminReasonBodySchema,
    extraResponses: {
      '404': legacyResponse('Email DLQ entry not found.')
    }
  },
  {
    path: '/audit/notifications/users/{id}/unsuppress-email',
    method: 'post',
    id: 'adminUnsuppressBouncedUser',
    summary: 'Clear email bounce suppression for a user',
    group: 'Delivery',
    description:
      'Sets `email_enabled = true`, strips `email_bounce_info`, and stamps `email_reenabled_at = now()` while keeping `email_bounces` rows for audit history. Returns `404` for missing or erased accounts.',
    pathSchema: userIdParamSchema,
    body: adminReasonBodySchema,
    extraResponses: {
      '404': legacyResponse('User not found or already erased.')
    }
  },
  {
    path: '/email/setup',
    method: 'get',
    id: 'adminGetEmailSetup',
    summary: 'Email setup status (cached live probe unless ?probe=1)',
    group: 'Delivery',
    description:
      'Provider, config status, set or missing per secret, a connection check (cached 60s, live with `?probe=1`), the newest bounce (masked) and the email DLQ depth. Never returns a secret value. House envelope.',
    extraResponses: { '500': setupInternalError }
  },
  {
    path: '/email/setup/test-send',
    method: 'post',
    id: 'adminSendTestEmail',
    summary: 'Send a test email to yourself',
    group: 'Delivery',
    description:
      "No body. Sends to the signed-in admin's own address. Answers `{ sent: true, messageId, to }`, with `to` masked, or `{ sent: false, kind, code }`.",
    extraResponses: {
      '400': envelopeResponse('Code `NO_EMAIL`: the admin account has no email address.'),
      '429': envelopeResponse('Code `RATE_LIMITED`: one test email per admin per minute.'),
      '500': setupInternalError,
      '503': envelopeOrLegacyResponse(
        'Redis is not available (`ErrorEnvelope`, code `SERVICE_UNAVAILABLE`), or the admin guard cannot reach Supabase auth (`LegacyError`).'
      )
    }
  },
  {
    path: '/audit/ghost-accounts',
    method: 'get',
    id: 'adminGetGhostAccounts',
    summary: 'List ghost or anonymous accounts (SQL paginated)',
    group: 'Users',
    query: ghostAccountsQuerySchema
  },
  {
    path: '/audit/ghost-accounts/summary',
    method: 'get',
    id: 'adminGetGhostAccountsSummary',
    summary: 'Ghost and anonymous account summary counts',
    group: 'Users',
    query: ghostSummaryQuerySchema
  },
  {
    path: '/audit/ghost-accounts/{id}/impact',
    method: 'get',
    id: 'adminGetGhostDeletionImpact',
    summary: 'FK dependency check before erasing a ghost account',
    group: 'Users',
    pathSchema: userIdParamSchema
  },
  {
    path: '/audit/ghost-accounts/{id}',
    method: 'delete',
    id: 'adminDeleteGhostAccount',
    summary: 'Smart-delete one ghost account',
    group: 'Users',
    description:
      'Re-reads the live auth account first. A user with blocking messages or owned documents outside Trash is soft-deleted; others are hard-deleted.',
    pathSchema: userIdParamSchema,
    extraResponses: {
      '409': legacyResponse(
        '`{ error }` names the refusal: `User not found`, `User is no longer a ghost account`, or `User is an admin`.'
      )
    }
  },
  {
    path: '/audit/ghost-accounts/bulk-delete',
    method: 'post',
    id: 'adminBulkDeleteGhostAccounts',
    summary: 'Bulk delete ghost accounts',
    group: 'Users',
    body: ghostBulkDeleteSchema
  },
  {
    path: '/audit/ghost-accounts/{id}/resend-confirmation',
    method: 'post',
    id: 'adminResendGhostConfirmation',
    summary: 'Resend confirmation email to a verified unconfirmed ghost account',
    group: 'Users',
    description:
      'Verifies the target user id is an unconfirmed ghost before calling auth.resend. Rate-limited fail-closed at 5 requests per admin per 15 minutes.',
    pathSchema: userIdParamSchema,
    extraResponses: {
      '404': legacyResponse('User not found.'),
      '409': legacyResponse('User does not have a pending email confirmation.')
    }
  },
  {
    path: '/audit/ghost-accounts/cleanup-anonymous',
    method: 'post',
    id: 'adminCleanupAnonymousSessions',
    summary: 'Delete up to 50 stale anonymous sessions',
    group: 'Users',
    body: ghostCleanupAnonymousSchema
  }
]

const toOperation = (route: AdminRoute): OpenApiOperation => {
  const parameters = [
    ...(route.params ?? []),
    ...(route.pathSchema ? toParameters(route.pathSchema, 'path') : []),
    ...(route.query ? toParameters(route.query, 'query') : [])
  ]
  const hasValidator = Boolean(route.query || route.body || route.pathSchema)

  return {
    operationId: route.id,
    summary: route.summary,
    description: [route.group, route.description].filter(Boolean).join(' — '),
    tags: ['Admin'],
    security: [{ adminBearer: [] }],
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(route.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: toJsonSchema(route.body) } }
          }
        }
      : {}),
    responses: {
      '200': {
        description: 'Endpoint-specific payload.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/AdminPayload' } } }
      },
      // zValidator is registered after adminAuthMiddleware, so a 400 here still
      // means the caller passed the admin gate.
      ...(hasValidator ? { '400': { $ref: '#/components/responses/ValidationError' } } : {}),
      '401': { $ref: '#/components/responses/LegacyUnauthorized' },
      '403': { $ref: '#/components/responses/LegacyForbidden' },
      '429': rateLimitedRef,
      '500': { $ref: '#/components/responses/LegacyInternalError' },
      '503': { $ref: '#/components/responses/LegacyInternalError' },
      ...route.extraResponses
    }
  }
}

export const adminPaths: OpenApiPaths = routes.reduce<OpenApiPaths>((paths, route) => {
  const fullPath = `/api/admin${route.path}`
  const item = paths[fullPath] ?? {}
  item[route.method] = toOperation(route)
  paths[fullPath] = item
  return paths
}, {})
