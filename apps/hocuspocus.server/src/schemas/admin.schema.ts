import { z } from 'zod'

import { DIGEST_MAX_KB_MAX, DIGEST_MAX_KB_MIN } from '../lib/email/digest'
import { MCP_USAGE_MAX_DAYS } from '../modules/mcp/infra/usageStore'

export const numericIdParamSchema = z.object({
  id: z.coerce.number().int().positive()
})

export const userIdParamSchema = z.object({
  id: z.string().uuid()
})

export const slugParamSchema = z.object({
  slug: z.string().min(1).max(300)
})

export const overviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional().default(30)
})

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  search: z.string().max(200).optional().default(''),
  sortBy: z
    .enum(['username', 'email', 'full_name', 'status', 'created_at', 'online_at'])
    .optional()
    .default('created_at'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc'),
  role: z.enum(['all', 'admin']).optional().default('all'),
  status: z.enum(['active', 'online', 'deleted', 'all']).optional().default('active'),
  delivery: z.enum(['all', 'push', 'email', 'bounced']).optional().default('all')
})

export const setAdminRoleSchema = z.object({
  grant: z.boolean(),
  reason: z.string().trim().max(300).optional()
})

export const listDocumentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  sortBy: z
    .enum(['title', 'updatedAt', 'createdAt', 'versionCount', 'headBytes'])
    .optional()
    .default('updatedAt'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc'),
  search: z.string().max(200).optional().default(''),
  status: z.enum(['live', 'trash']).optional().default('live'),
  ownerId: z.string().uuid().optional()
})

export const updateDocumentSchema = z
  .object({
    isPrivate: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    reason: z.string().trim().max(300).optional()
  })
  .refine((body) => body.isPrivate !== undefined || body.readOnly !== undefined, {
    message: 'isPrivate or readOnly is required'
  })

export const deleteDocumentSchema = z.object({
  confirmSlug: z.string().min(1, 'Confirmation slug is required'),
  reason: z.string().trim().max(300).optional()
})

export const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
  days: z.coerce.number().int().min(1).max(90).optional().default(7)
})

export const trendQuerySchema = z.object({
  slug: z.string().optional(),
  days: z.coerce.number().int().min(1).max(90).optional().default(30)
})

export const daysQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional().default(30)
})

export const staleDocumentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  minScore: z.coerce.number().int().min(0).max(100).optional().default(0),
  maxVersions: z.coerce.number().int().min(1).optional(),
  maxHeadBytes: z.coerce.number().int().min(0).optional(),
  // Hard 7-day floor: prevents freshly created pads from ever entering stale purge.
  minAgeDays: z.coerce.number().int().min(7).max(3650).optional().default(7),
  sortBy: z
    .enum(['stale_score', 'version_count', 'head_bytes', 'age_days', 'days_inactive'])
    .optional()
    .default('stale_score'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc')
})

export const bulkDeleteSchema = z.object({
  slugs: z.array(z.string().min(1)).min(1).max(100),
  dryRun: z.boolean().optional().default(false),
  reason: z.string().trim().max(300).optional()
})

export const auditFailedSubsQuerySchema = z.object({
  minFailures: z.coerce.number().int().min(0).max(100).optional().default(0),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100)
})

export const auditEmailBouncesQuerySchema = z.object({
  bounceType: z.enum(['hard', 'soft', 'complaint']).optional(),
  days: z.coerce.number().int().min(1).max(365).optional().default(30),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100)
})

export const disableFailedSubsSchema = z.object({
  minFailures: z.number().int().min(1).default(5),
  errorPattern: z.string().max(200).optional().default('%'),
  subscriptionIds: z.array(z.string().uuid()).max(500).optional(),
  reason: z.string().trim().max(300).optional()
})

export const deleteInactiveSubsSchema = z.object({
  subscriptionIds: z.array(z.string().uuid()).max(500).optional(),
  reason: z.string().trim().max(300).optional()
})

export const dlqQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20)
})

export const dlqJobIdParamSchema = z.object({
  jobId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !value.includes(':'), 'Invalid job ID')
})

export const adminReasonBodySchema = z.object({
  reason: z.string().trim().max(300).optional()
})

export const pushActivityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20)
})

export const ghostAccountsQuerySchema = z.object({
  minAgeDays: z.coerce.number().int().min(0).max(3650).optional().default(7),
  ghostType: z
    .enum([
      'unconfirmed_magic_link',
      'abandoned_sso',
      'stale_unconfirmed',
      'never_signed_in',
      'stale_anonymous',
      'anonymous_session',
      'orphaned_auth'
    ])
    .optional(),
  includeAnonymous: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).optional().default(1),
  perPage: z.coerce.number().int().min(1).max(100).optional().default(20)
})

export const ghostSummaryQuerySchema = z.object({
  minAgeDays: z.coerce.number().int().min(0).max(3650).optional().default(7)
})

export const ghostBulkDeleteSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(50),
  reason: z.string().trim().max(300).optional()
})

export const ghostCleanupAnonymousSchema = z.object({
  minAgeDays: z.number().int().min(30).default(90),
  reason: z.string().trim().max(300).optional()
})

export const workspaceMediaStorageStatSchema = z.object({
  workspace_id: z.string(),
  slug: z.string().nullable(),
  name: z.string().nullable(),
  document_slug: z.string().nullable().optional(),
  document_title: z.string().nullable().optional(),
  total_bytes: z.number(),
  object_count: z.number(),
  quota_bytes: z.number(),
  usage_percent: z.number()
})

export const workspaceMediaStorageSummarySchema = z.object({
  total_bytes: z.number(),
  total_objects: z.number(),
  workspace_count: z.number(),
  over_quota_count: z.number(),
  quota_bytes: z.number()
})

export const mediaStorageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  search: z.string().max(200).optional().default(''),
  sortBy: z.enum(['name', 'object_count', 'total_bytes']).optional().default('total_bytes'),
  sortDir: z.enum(['asc', 'desc']).optional().default('desc')
})

export const digestSettingsBodySchema = z
  .object({
    grouping: z.enum(['auto', 'document', 'aggregate']).optional(),
    maxKb: z.number().int().min(DIGEST_MAX_KB_MIN).max(DIGEST_MAX_KB_MAX).optional()
  })
  .refine((body) => body.grouping !== undefined || body.maxKb !== undefined, {
    message: 'grouping or maxKb is required'
  })

export const mcpUsageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MCP_USAGE_MAX_DAYS).default(7)
})

export type NumericIdParam = z.infer<typeof numericIdParamSchema>
export type UserIdParamInput = z.infer<typeof userIdParamSchema>
export type SlugParam = z.infer<typeof slugParamSchema>
export type OverviewQuery = z.infer<typeof overviewQuerySchema>
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>
export type SetAdminRoleInput = z.infer<typeof setAdminRoleSchema>
export type ListDocumentsQuery = z.infer<typeof listDocumentsQuerySchema>
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>
export type DeleteDocumentInput = z.infer<typeof deleteDocumentSchema>
export type StaleDocumentsQuery = z.infer<typeof staleDocumentsQuerySchema>
export type BulkDeleteInput = z.infer<typeof bulkDeleteSchema>
export type AuditFailedSubsQuery = z.infer<typeof auditFailedSubsQuerySchema>
export type AuditEmailBouncesQuery = z.infer<typeof auditEmailBouncesQuerySchema>
export type DisableFailedSubsInput = z.infer<typeof disableFailedSubsSchema>
export type DeleteInactiveSubsInput = z.infer<typeof deleteInactiveSubsSchema>
export type DlqQuery = z.infer<typeof dlqQuerySchema>
export type DlqJobIdParam = z.infer<typeof dlqJobIdParamSchema>
export type AdminReasonBody = z.infer<typeof adminReasonBodySchema>
export type PushActivityQuery = z.infer<typeof pushActivityQuerySchema>
export type GhostAccountsQuery = z.infer<typeof ghostAccountsQuerySchema>
export type GhostSummaryQuery = z.infer<typeof ghostSummaryQuerySchema>
export type GhostBulkDeleteInput = z.infer<typeof ghostBulkDeleteSchema>
export type GhostCleanupAnonymousInput = z.infer<typeof ghostCleanupAnonymousSchema>
export type WorkspaceMediaStorageStat = z.infer<typeof workspaceMediaStorageStatSchema>
export type WorkspaceMediaStorageSummary = z.infer<typeof workspaceMediaStorageSummarySchema>
export type MediaStorageQuery = z.infer<typeof mediaStorageQuerySchema>
export type DigestSettingsBody = z.infer<typeof digestSettingsBodySchema>
export type McpUsageQuery = z.infer<typeof mcpUsageQuerySchema>
