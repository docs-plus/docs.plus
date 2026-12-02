import { API_URL } from '@/constants/config'
import { getValidAccessToken } from '@/contexts/AdminAuthContext'
import type {
  AuditFailedSubscription,
  DeleteInactiveResult,
  DeletionImpact,
  DeliverySummaryResponse,
  DigestMailSettings,
  DisableResult,
  DLQContents,
  Document,
  DocumentDetail,
  EmailBounce,
  EmailDlqActionResult,
  EmailSetup,
  GhostAccountsResponse,
  GhostBulkDeleteResult,
  GhostCleanupResult,
  GhostDeleteResult,
  GhostDeletionImpact,
  GhostSummary,
  McpUsage,
  MediaStorageListResponse,
  MediaStorageSortBy,
  OverviewResponse,
  PaginatedResponse,
  PushRecentActivity,
  StaleDocument,
  StaleDocumentsSummary,
  TestSendResult,
  UnsuppressUserEmailResult,
  User,
  UserDetail
} from '@/types'

function extractErrorMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('error' in body)) return null
  const err = body.error
  if (typeof err === 'string') return err
  if (
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof err.message === 'string'
  ) {
    return err.message
  }
  return null
}

/**
 * Authenticated fetch wrapper for all admin routes. System-wide aggregates and
 * directory views always run through Hocuspocus's service_role admin API.
 */
export async function fetchApi<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const accessToken = await getValidAccessToken()

  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    headers: {
      ...(options?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${accessToken}`,
      ...options?.headers
    }
  })

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const serverMessage = extractErrorMessage(body)

    if (response.status === 401) {
      throw new Error(serverMessage || 'Session expired. Sign in again.')
    }
    if (response.status === 403) {
      throw new Error(serverMessage || 'Admin access required.')
    }

    throw new Error(serverMessage || `API error: ${response.status}`)
  }
  return response.json()
}

// Overview domain
export async function fetchOverview(days: 7 | 30 | 90 = 30): Promise<OverviewResponse> {
  return fetchApi(`/api/admin/overview?days=${days}`)
}

// Users domain
export async function fetchUsers(options: {
  page: number
  limit?: number
  search?: string
  sortBy?: string
  sortDir?: 'asc' | 'desc'
  role?: 'all' | 'admin'
  status?: 'active' | 'online' | 'deleted' | 'all'
  delivery?: 'all' | 'push' | 'email' | 'bounced'
}) {
  const params = new URLSearchParams({
    page: String(options.page),
    limit: String(options.limit ?? 20)
  })
  if (options.search) params.set('search', options.search)
  if (options.sortBy) params.set('sortBy', options.sortBy)
  if (options.sortDir) params.set('sortDir', options.sortDir)
  if (options.role && options.role !== 'all') params.set('role', options.role)
  if (options.status && options.status !== 'active') params.set('status', options.status)
  if (options.delivery && options.delivery !== 'all') params.set('delivery', options.delivery)
  return fetchApi<{
    data: User[]
    total: number
    page: number
    limit: number
    totalPages: number
  }>(`/api/admin/users?${params.toString()}`)
}

export async function fetchUserDetail(userId: string): Promise<UserDetail> {
  return fetchApi(`/api/admin/users/${encodeURIComponent(userId)}`)
}

export async function setAdminRole(
  userId: string,
  grant: boolean,
  reason?: string
): Promise<{ success: boolean; is_admin: boolean; changed: boolean }> {
  return fetchApi(`/api/admin/users/${encodeURIComponent(userId)}/admin`, {
    method: 'PUT',
    body: JSON.stringify({ grant, ...(reason ? { reason } : {}) })
  })
}

export async function deleteUserAccount(userId: string): Promise<{ success: boolean }> {
  return fetchApi(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE'
  })
}

export async function fetchGhostAccounts(options?: {
  minAgeDays?: number
  ghostType?: string
  includeAnonymous?: boolean
  page?: number
  perPage?: number
}): Promise<GhostAccountsResponse> {
  const params = new URLSearchParams()
  if (options?.minAgeDays !== undefined) params.set('minAgeDays', String(options.minAgeDays))
  if (options?.ghostType) params.set('ghostType', options.ghostType)
  if (options?.includeAnonymous !== undefined) {
    params.set('includeAnonymous', options.includeAnonymous ? 'true' : 'false')
  }
  if (options?.page) params.set('page', String(options.page))
  if (options?.perPage) params.set('perPage', String(options.perPage))
  return fetchApi(`/api/admin/audit/ghost-accounts?${params.toString()}`)
}

export async function fetchGhostSummary(minAgeDays = 7): Promise<GhostSummary> {
  return fetchApi(`/api/admin/audit/ghost-accounts/summary?minAgeDays=${minAgeDays}`)
}

export async function fetchGhostDeletionImpact(userId: string): Promise<GhostDeletionImpact> {
  return fetchApi(`/api/admin/audit/ghost-accounts/${encodeURIComponent(userId)}/impact`)
}

export async function deleteGhostAccount(userId: string): Promise<GhostDeleteResult> {
  return fetchApi(`/api/admin/audit/ghost-accounts/${encodeURIComponent(userId)}`, {
    method: 'DELETE'
  })
}

export async function bulkDeleteGhostAccounts(
  userIds: string[],
  reason?: string
): Promise<GhostBulkDeleteResult> {
  return fetchApi('/api/admin/audit/ghost-accounts/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ userIds, ...(reason ? { reason } : {}) })
  })
}

export async function resendGhostConfirmation(userId: string): Promise<{ success: boolean }> {
  return fetchApi(
    `/api/admin/audit/ghost-accounts/${encodeURIComponent(userId)}/resend-confirmation`,
    { method: 'POST' }
  )
}

export async function cleanupAnonymousSessions(
  minAgeDays = 90,
  reason?: string
): Promise<GhostCleanupResult> {
  return fetchApi('/api/admin/audit/ghost-accounts/cleanup-anonymous', {
    method: 'POST',
    body: JSON.stringify({ minAgeDays, ...(reason ? { reason } : {}) })
  })
}

// Documents domain
export async function fetchDocuments(options: {
  page: number
  limit?: number
  sortBy?: string
  sortDir?: 'asc' | 'desc'
  search?: string
  status?: 'live' | 'trash'
  ownerId?: string
}): Promise<PaginatedResponse<Document>> {
  const params = new URLSearchParams({
    page: String(options.page),
    limit: String(options.limit ?? 20),
    status: options.status ?? 'live'
  })
  if (options.sortBy) params.set('sortBy', options.sortBy)
  if (options.sortDir) params.set('sortDir', options.sortDir)
  if (options.search) params.set('search', options.search)
  if (options.ownerId) params.set('ownerId', options.ownerId)
  return fetchApi(`/api/admin/documents?${params.toString()}`)
}

export async function fetchDocumentDetail(slug: string): Promise<DocumentDetail> {
  return fetchApi(`/api/admin/documents/${encodeURIComponent(slug)}/detail`)
}

export async function updateDocumentFlags(
  id: number | string,
  flags: { isPrivate?: boolean; readOnly?: boolean; reason?: string }
): Promise<{
  id: number
  docId: string
  title: string | null
  isPrivate: boolean
  readOnly: boolean
  updatedAt: string
}> {
  return fetchApi(`/api/admin/documents/${encodeURIComponent(String(id))}`, {
    method: 'PATCH',
    body: JSON.stringify(flags)
  })
}

export async function getDocumentDeletionImpact(id: number | string): Promise<DeletionImpact> {
  return fetchApi(`/api/admin/documents/${encodeURIComponent(String(id))}/deletion-impact`)
}

export async function deleteDocument(
  id: number | string,
  confirmSlug: string,
  reason?: string
): Promise<{
  success: boolean
  deleted: { id: number; slug: string; title: string | null }
  workspaceDeleted: boolean
}> {
  return fetchApi(`/api/admin/documents/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
    body: JSON.stringify({ confirmSlug, ...(reason ? { reason } : {}) })
  })
}

export async function fetchStaleDocumentsSummary(): Promise<StaleDocumentsSummary> {
  return fetchApi('/api/admin/documents/stale/summary')
}

export async function fetchStaleDocuments(
  page: number,
  limit = 20,
  options?: {
    minScore?: number
    maxVersions?: number
    maxHeadBytes?: number
    minAgeDays?: number
    sortBy?: string
    sortDir?: 'asc' | 'desc'
  }
): Promise<PaginatedResponse<StaleDocument>> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit)
  })
  if (options?.minScore !== undefined) params.set('minScore', String(options.minScore))
  if (options?.maxVersions !== undefined) params.set('maxVersions', String(options.maxVersions))
  if (options?.maxHeadBytes !== undefined) params.set('maxHeadBytes', String(options.maxHeadBytes))
  if (options?.minAgeDays !== undefined) params.set('minAgeDays', String(options.minAgeDays))
  if (options?.sortBy) params.set('sortBy', options.sortBy)
  if (options?.sortDir) params.set('sortDir', options.sortDir)

  return fetchApi(`/api/admin/documents/stale?${params.toString()}`)
}

export async function bulkDeleteStaleDocuments(
  slugs: string[],
  dryRun = false,
  reason?: string
): Promise<{
  success?: boolean
  dryRun: boolean
  documentsFound?: number
  documents?: { slug: string; title: string | null }[]
  deleted?: number
  failed?: number
  workspacesDeleted?: number
  deletedDocuments?: { slug: string; title: string | null }[]
  failedDocuments?: { slug: string; error: string }[]
}> {
  return fetchApi('/api/admin/documents/stale/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ slugs, dryRun, ...(reason ? { reason } : {}) })
  })
}

export async function fetchMediaStorageList(
  page: number,
  limit = 20,
  options?: {
    search?: string
    sortBy?: MediaStorageSortBy
    sortDir?: 'asc' | 'desc'
  }
): Promise<MediaStorageListResponse> {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit)
  })
  if (options?.search) params.set('search', options.search)
  if (options?.sortBy) params.set('sortBy', options.sortBy)
  if (options?.sortDir) params.set('sortDir', options.sortDir)
  return fetchApi(`/api/admin/audit/media-storage?${params.toString()}`)
}

// Delivery domain
export async function fetchDeliverySummary(): Promise<DeliverySummaryResponse> {
  return fetchApi('/api/admin/delivery/summary')
}

export async function fetchEmailSetup(options?: {
  probe?: boolean
  signal?: AbortSignal
}): Promise<EmailSetup> {
  const qs = options?.probe ? '?probe=1' : ''
  const body = await fetchApi<{ data: EmailSetup }>(`/api/admin/email/setup${qs}`, {
    signal: options?.signal
  })
  return body.data
}

export async function sendTestEmail(): Promise<TestSendResult> {
  const body = await fetchApi<{ data: TestSendResult }>('/api/admin/email/setup/test-send', {
    method: 'POST'
  })
  return body.data
}

export async function fetchDigestGrouping(): Promise<DigestMailSettings> {
  return fetchApi('/api/admin/email/digest-grouping')
}

export async function saveDigestGrouping(
  body: Partial<DigestMailSettings>
): Promise<DigestMailSettings> {
  return fetchApi('/api/admin/email/digest-grouping', {
    method: 'PUT',
    body: JSON.stringify(body)
  })
}

export async function fetchPushRecentActivity(limit = 20): Promise<PushRecentActivity[]> {
  return fetchApi(`/api/admin/push/recent-activity?limit=${limit}`)
}

export async function fetchAuditFailedSubscriptions(
  minFailures = 0,
  limit = 100
): Promise<AuditFailedSubscription[]> {
  const params = new URLSearchParams({
    minFailures: String(minFailures),
    limit: String(limit)
  })
  return fetchApi(`/api/admin/audit/notifications/failed-subscriptions?${params.toString()}`)
}

export async function fetchEmailBounces(options?: {
  bounceType?: string
  days?: number
  limit?: number
}): Promise<EmailBounce[]> {
  const params = new URLSearchParams()
  if (options?.bounceType) params.set('bounceType', options.bounceType)
  if (options?.days) params.set('days', String(options.days))
  if (options?.limit) params.set('limit', String(options.limit))
  return fetchApi(`/api/admin/audit/notifications/email-bounces?${params.toString()}`)
}

export async function disableFailedSubscriptions(options: {
  minFailures?: number
  errorPattern?: string
  subscriptionIds?: string[]
  reason?: string
}): Promise<DisableResult> {
  const { minFailures = 5, errorPattern, subscriptionIds, reason } = options
  return fetchApi('/api/admin/audit/notifications/disable-failed', {
    method: 'POST',
    body: JSON.stringify({
      minFailures,
      errorPattern,
      subscriptionIds,
      ...(reason ? { reason } : {})
    })
  })
}

export async function deleteInactiveSubscriptions(
  subscriptionIds?: string[],
  reason?: string
): Promise<DeleteInactiveResult> {
  return fetchApi('/api/admin/audit/notifications/delete-inactive', {
    method: 'POST',
    body: JSON.stringify({ subscriptionIds, ...(reason ? { reason } : {}) })
  })
}

export async function fetchDLQContents(limit = 20): Promise<DLQContents> {
  return fetchApi(`/api/admin/audit/notifications/dlq?limit=${limit}`)
}

export async function runEmailDlqAction(
  jobId: string,
  action: 'replay' | 'discard',
  reason?: string
): Promise<EmailDlqActionResult> {
  return fetchApi(
    `/api/admin/audit/notifications/dlq/email/${encodeURIComponent(jobId)}/${action}`,
    {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {})
    }
  )
}

export async function unsuppressBouncedUser(
  userId: string,
  reason?: string
): Promise<UnsuppressUserEmailResult> {
  return fetchApi(
    `/api/admin/audit/notifications/users/${encodeURIComponent(userId)}/unsuppress-email`,
    {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {})
    }
  )
}

// MCP domain
export async function fetchMcpUsage(days: number): Promise<McpUsage> {
  const body = await fetchApi<{ data: McpUsage }>(`/api/admin/mcp/usage?days=${days}`)
  return body.data
}
