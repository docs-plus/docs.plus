export type SortDirection = 'asc' | 'desc'

export interface PaginatedResponse<T> {
  data: T[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
}

export interface UserNotificationSubs {
  web: boolean
  ios: boolean
  android: boolean
  email: boolean
  email_suppressed?: boolean
}

export interface User {
  id: string
  username: string | null
  email: string | null
  full_name: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
  status: string
  created_at: string
  online_at: string | null
  deleted_at: string | null
  is_admin: boolean
  document_count: number
  notifications: UserNotificationSubs
}

export interface UserDetail {
  id: string
  username: string | null
  email: string | null
  fullName: string | null
  avatarUrl: string | null
  avatarUpdatedAt: string | null
  status: string
  createdAt: string | null
  onlineAt: string | null
  deletedAt: string | null
  isAdmin: boolean
  auth: {
    provider: string
    isAnonymous: boolean
    emailConfirmedAt: string | null
    lastSignInAt: string | null
    bannedUntil: string | null
  } | null
  delivery: {
    emailEnabled: boolean
    emailFrequency: string | null
    pushDevices: Array<{
      id: string
      device_name: string | null
      platform: string
      is_active: boolean
      failed_count: number
      last_error: string | null
      last_used_at: string | null
      created_at: string
    }>
    bounces: Array<{
      id: string
      bounce_type: string
      provider: string | null
      reason: string | null
      created_at: string
    }>
  }
  documents: {
    liveCount: number
    trashedCount: number
    items: Array<{
      id: number
      slug: string
      title: string | null
      isPrivate: boolean
      readOnly: boolean
      versionCount: number
      headBytes: number
      updatedAt: string
      deletedAt: string | null
    }>
  }
  joinedWorkspacesCount: number
}

export interface Document {
  id: number
  docId: string
  documentId: string
  title: string | null
  headline: string | null
  isPrivate: boolean
  readOnly: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  versionCount: number
  headBytes: number
  totalVersionBytes: number
  ownerId: string | null
  ownerName: string | null
  ownerEmail: string | null
  ownerAvatarUrl: string | null
  ownerAvatarUpdatedAt: string | null
  memberCount: number
  views7d: number
  uniqueUsers7d: number
}

export interface DocumentDetail {
  id: number
  slug: string
  documentId: string
  title: string | null
  description: string | null
  isPrivate: boolean
  readOnly: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  lastOpenedAt: string | null
  versionCount: number
  headBytes: number
  totalVersionBytes: number
  isLargeHead: boolean
  owner: {
    id: string | null
    username: string | null
    email: string | null
    fullName: string | null
    avatarUrl: string | null
    avatarUpdatedAt: string | null
  } | null
  saveTriggers: Record<string, number>
  chat: {
    hasWorkspace: boolean
    channels: number
    messages: number
    members: number
    mediaBytes: number
    mediaObjects: number
  }
  views: {
    total_views?: number
    unique_users?: number
    views_7d?: number
    views_30d?: number
    avg_duration_ms?: number
    last_viewed_at?: string | null
  } | null
}

export interface DocumentStats {
  total: number
  trashed: number
  private: number
  readOnly: number
  totalVersions: number
  recentlyCreated: number
  avgVersionsPerDoc: number
  totalHeadBytes: number
  totalVersionBytes: number
  largeHeadCount: number
}

export interface DeletionImpact {
  document: {
    id: number
    slug: string
    title: string | null
    versionCount: number
    headBytes: number
    totalVersionBytes: number
    createdAt: string
  }
  owner: {
    username: string | null
    email: string | null
  } | null
  workspace: {
    id: string
    channelCount: number
    messageCount: number
    memberCount: number
    mediaBytes: number
    mediaObjects: number
  } | null
}

export interface PlatformStats {
  users: {
    total: number
    deleted: number
    online: number
    newToday: number
    newThisWeek: number
    newThisMonth: number
  }
  channels: {
    total: number
    activeThisWeek: number
  }
  messages: {
    total: number
    today: number
    thisWeek: number
  }
  notifications: {
    total: number
    unread: number
  }
}

export interface NotificationStats {
  total: number
  unread: number
  readRate: number
  byType: Record<string, number>
}

export interface ViewsSummary {
  total_views: number
  unique_visitors: number
  unique_visitors_7d: number
  unique_visitors_30d: number
  unique_visitors_90d: number
  views_today: number
  views_7d: number
  views_30d: number
  views_90d: number
  avg_duration_ms: number
  bounce_rate: number
  user_types: {
    authenticated: number
    anonymous: number
    guest: number
  }
  devices: {
    desktop: number
    mobile: number
    tablet: number
  }
}

export interface TopViewedDocument {
  document_slug: string
  slug: string | null
  title: string
  views: number
  unique_visitors: number
  avg_duration_ms: number
  bounce_rate: number
}

export interface ViewsTrendPoint {
  view_date: string
  views: number
  unique_visitors: number
}

export interface SignupsTrendPoint {
  day: string
  signups: number
}

export interface DocumentCreationPoint {
  day: string
  documents: number
}

export interface ActiveUsersSummary {
  active_chatters_7d: number
  active_chatters_30d: number
  active_readers_7d: number
  active_readers_30d: number
  seen_recently_7d: number
  seen_recently_30d: number
  total_users: number
}

export interface UserLifecycleSegments {
  new: number
  active: number
  at_risk: number
  churned: number
  total: number
  new_pct: number
  active_pct: number
  at_risk_pct: number
  churned_pct: number
}

export interface OverviewMcpSummary {
  available: boolean
  windowDays: number
  totalCalls: number
  failedCalls: number
  errorRate: number | null
  callers: number | '<5'
  registeredAppsCount: number | null
}

export interface OverviewResponse {
  windowDays: number
  refreshedAt: string
  documents: DocumentStats | null
  platform: PlatformStats | null
  viewsSummary: ViewsSummary | null
  topDocuments: TopViewedDocument[] | null
  viewsTrend: ViewsTrendPoint[]
  signupsTrend: SignupsTrendPoint[]
  documentCreationTrend: DocumentCreationPoint[]
  activeUsers: ActiveUsersSummary | null
  lifecycleSegments: UserLifecycleSegments | null
  mcpSummary: OverviewMcpSummary | null
  errors: string[]
}

export interface PushPipelineStats {
  queueDepth: number
  oldestMessageAge: number
  messagesProcessed: number
  totalSubscriptions: number
  activeSubscriptions: number
  inactiveSubscriptions: number
  failedSubscriptions: number
  lastPushSent: string | null
  consumerStatus: 'idle' | 'healthy' | 'backlog' | 'critical' | string
}

export interface PushSubscriptionSummary {
  total: number
  active: number
  inactive: number
  failed: number
  used_7d: number
  unique_active_users: number
  by_platform: {
    web: number
    ios: number
    android: number
  }
}

export type VapidStatus = 'ready' | 'off' | 'invalid'

export interface PushGatewayRawHealth {
  vapid_configured: boolean
  vapid_status?: VapidStatus
  vapid_subject: string | null
  queue_connected: boolean
  pending_jobs: number
  failed_jobs: number
  sent_last_hour: number
}

export interface PushRecentActivity {
  id: string
  user_id: string | null
  username: string | null
  email: string | null
  full_name: string | null
  device_name: string | null
  platform: string
  is_active: boolean
  failed_count: number
  last_used_at: string | null
  created_at: string
}

export interface NotificationHealth {
  push: {
    total_subscriptions: number
    active_subscriptions: number
    failed_subscriptions: number
    disabled_subscriptions: number
    auto_deactivated_expired: number
    delivery_rate: number | null
  }
  email: {
    total_queued: number
    sent: number
    failed: number
    pending: number
    processing: number
    skipped: number
    hard_bounces: number
    soft_bounces: number
    complaints: number
    delivery_rate: number | null
  }
}

export interface PushFailureSummary {
  error_category: string
  platform: string
  failure_count: number
  affected_users: number
  last_failure_at: string | null
  sample_errors: string[]
}

export interface EmailFailureSummary {
  source: 'queue' | 'bounce'
  error_category: string
  failure_count: number
  affected_users: number
  last_failure_at: string | null
}

export interface SentLogCounts7d {
  emailSent7d: number
  pushJobs7d: number
  pushDeliveries7d: number
}

export interface DeliveryHealth7d {
  windowDays: number
  emailSent: number
  hardBounces: number
  softBounces: number
  complaints: number
  hardBounceRatePct: number | null
  softBounceRatePct: number | null
  complaintRatePct: number | null
  complaintTargetPct: number
  bellNotifications: number
  bellRead: number
  bellReadRatePct: number | null
}

export interface DeliveryOptOutCounts {
  since: string
  unfollowDoc: number
  globalCategory: number
  weekly: number
  undo: number
  windowDays?: number
  source?: 'redis' | 'process'
}

export interface DeliverySummaryResponse {
  refreshedAt: string
  health: NotificationHealth | null
  pushSummary: PushSubscriptionSummary | null
  pushQueue: PushPipelineStats | null
  notifications: NotificationStats | null
  sentLog7d: SentLogCounts7d | null
  pushFailures: PushFailureSummary[]
  emailFailures: EmailFailureSummary[]
  pushGateway: PushGatewayRawHealth | null
  emailDlqCount?: number | null
  deliveryHealth7d?: DeliveryHealth7d | null
  optOuts?: DeliveryOptOutCounts | null
  errors: string[]
}

export interface AuditFailedSubscription {
  subscription_id: string
  user_id: string
  username: string | null
  user_email: string | null
  platform: string
  error_category: string
  last_error: string | null
  failed_count: number
  is_active: boolean
  last_failure_at: string | null
  created_at: string
}

export interface EmailBounce {
  bounce_id: string
  email: string
  bounce_type: string
  provider: string | null
  reason: string | null
  user_id: string | null
  username: string | null
  bounced_at: string
}

export interface EmailDlqJob {
  id: string
  name: string
  timestamp: number
  failedAt: string | null
  type: string
  failureKind: string | null
  failureCode: string | null
  to: string[]
  failedReason: string | null
  replayWindowExpired?: boolean
}

export interface DLQContents {
  email: { jobs: EmailDlqJob[]; count: number }
  error?: string
}

export interface EmailDlqActionResult {
  success: boolean
  jobId: string
}

export interface UnsuppressUserEmailResult {
  success: boolean
  user_id: string
  email_reenabled_at: string
  cleared_bounce_info: boolean
}

export interface DisableResult {
  success: boolean
  disabled_count: number
  subscription_ids: string[]
}

export interface DeleteInactiveResult {
  success: boolean
  deleted_count: number
}

export interface StaleDocument {
  id: number
  slug: string
  documentId: string
  title: string | null
  ownerId: string | null
  owner_name: string | null
  owner_email: string | null
  owner_avatar_url: string | null
  owner_avatar_updated_at: string | null
  is_private: boolean
  read_only: boolean
  created_at: string
  updated_at: string
  version_count: number
  head_bytes: number
  total_version_bytes: number
  views_7d: number
  views_30d: number
  last_viewed_at: string | null
  age_days: number
  days_inactive: number
  stale_score: number
  stale_reason: string
}

export interface StaleDocumentsSummary {
  total_documents: number
  total_stale: number
  stale_percentage: number
  ghost_docs: number
  abandoned_90d: number
  low_engagement: number
  recoverable_bytes: number
  min_age_days: number
}

export interface WorkspaceMediaStorageStat {
  workspace_id: string
  slug: string | null
  name: string | null
  document_slug?: string | null
  document_title?: string | null
  total_bytes: number
  object_count: number
  quota_bytes: number
  usage_percent: number
}

export interface WorkspaceMediaStorageSummary {
  total_bytes: number
  total_objects: number
  workspace_count: number
  over_quota_count: number
  quota_bytes: number
}

export type MediaStorageSortBy = 'name' | 'object_count' | 'total_bytes'

export interface MediaStorageListResponse {
  summary: WorkspaceMediaStorageSummary
  data: WorkspaceMediaStorageStat[]
  pagination: PaginatedResponse<WorkspaceMediaStorageStat>['pagination']
}

export type GhostType =
  | 'unconfirmed_magic_link'
  | 'abandoned_sso'
  | 'stale_unconfirmed'
  | 'never_signed_in'
  | 'stale_anonymous'
  | 'anonymous_session'
  | 'orphaned_auth'

export interface GhostAccount {
  id: string
  email: string | null
  username: string | null
  full_name: string | null
  provider: string
  created_at: string
  email_confirmed_at: string | null
  last_sign_in_at: string | null
  is_anonymous: boolean
  age_days: number
  has_public_profile: boolean
  ghost_type: GhostType
}

export interface GhostAccountsResponse {
  ghosts: GhostAccount[]
  total: number
  page: number
  perPage: number
  totalPages: number
}

export interface GhostSummary {
  total_auth_users: number
  total_public_users: number
  total_ghosts: number
  unconfirmed_magic_link: number
  stale_unconfirmed: number
  never_signed_in: number
  orphaned_auth: number
  total_anonymous: number
  stale_anonymous_90d: number
  never_active_public: number
  soft_deleted_public: number
}

export interface GhostDeletionImpact {
  message_count: number
  channel_memberships: number
  push_subscriptions: number
  email_queue_items: number
  notifications_received: number
  has_blocking_messages: boolean
}

export interface GhostDeleteResult {
  success: boolean
  strategy: 'hard_delete' | 'soft_delete'
  reason?: string
}

export interface GhostBulkDeleteResult {
  success: boolean
  hard_deleted: number
  soft_deleted: number
  failed: number
  errors: string[]
}

export interface GhostCleanupResult {
  success: boolean
  deleted: number
  failed: number
  remaining: number
}

export interface UserConnectedApp {
  name: string
  origins: string[]
}

export interface UserConnectedApps {
  available: boolean
  users: Record<string, UserConnectedApp[]>
}

export interface McpUsage {
  available: boolean
  totalCalls: number
  failedCalls: number
  errorRate: number | null
  days: { day: string; calls: number; callers: number | '<5' }[]
  callers: number | '<5'
  tools: { tool: string; outcome: string; calls: number }[]
  apps: { name: string; calls: number }[]
  registeredApps: { name: string; createdAt: string; redirectOrigins: string[] }[] | null
}

export type DigestGrouping = 'auto' | 'document' | 'aggregate'

export interface DigestMailSettings {
  grouping: DigestGrouping
  maxKb: number
}

export interface EmailSetup {
  status: 'ready' | 'off' | 'invalid'
  problems: string[]
  provider: string | null
  from: string | null
  namespace: string | null
  smtp: { host: string | null; port: number }
  publicUrl: string | null
  secrets: Record<string, 'set' | 'missing'>
  webhook: { secret: 'set' | 'missing' | 'invalid'; url: string | null }
  connection:
    | { state: 'ok'; note?: 'send_only_key' }
    | { state: 'failed'; kind: string; code: string }
    | { state: 'timeout' }
    | { state: 'skipped' }
  latestBounce:
    | { state: 'none' }
    | { state: 'unavailable' }
    | {
        state: 'found'
        email: string
        bounceType: string
        provider: string | null
        reason: string | null
        bouncedAt: string
      }
  queue: { connected: boolean; pending: number; dlqDepth: number | null }
  envToAdd: string[]
}

export type TestSendResult =
  { sent: true; messageId: string; to: string } | { sent: false; kind: string; code: string }
