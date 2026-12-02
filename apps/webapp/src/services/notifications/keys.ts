import type { UnreadNotificationCounts } from '@api'
import type { TNotification, TTab } from '@types'

export type NotificationCountsBucket = UnreadNotificationCounts
export type NotificationCountsMode = 'realtime' | 'poll'
export type NotificationFeedScope = 'workspace' | 'all'

export type NotificationFeedPage = {
  items: TNotification[]
  hasMore: boolean
}

export const NOTIFICATION_PAGE_SIZE = 10
export const POLL_THROTTLE_MS = 30_000
export const NOTIFICATIONS_SYNC_CHANNEL = 'docsplus-notifications-sync'
export const EMPTY_COUNTS: NotificationCountsBucket = { direct: 0, passive: 0 }

const DIRECT_TYPE_SET = new Set<string>(['mention', 'reply', 'channel_event', 'system_alert'])

export function isDirectNotificationType(type: string | null | undefined): boolean {
  return Boolean(type && DIRECT_TYPE_SET.has(type))
}

export function totalNotificationCount(bucket: NotificationCountsBucket): number {
  return bucket.direct + bucket.passive
}

export function isSystemNotification(
  notification: Pick<TNotification, 'type' | 'sender'>
): boolean {
  return (
    notification.type === 'system_alert' ||
    (notification.type !== 'content_change' && !notification.sender?.id)
  )
}

/**
 * Resolves the workspace scope of a notification row or broadcast record:
 * - `string`: scoped to that workspace (`content_change` stores its document ID in `channel_id`)
 * - `null`: account-wide row (`channel_id === null`, e.g. system alerts)
 * - `undefined`: channel-scoped row whose workspace ID is unknown (update `'all'` only)
 */
export function resolveNotificationWorkspaceId(
  notification: Pick<TNotification, 'workspace_id' | 'channel_id' | 'type'>
): string | null | undefined {
  if (notification.workspace_id) return notification.workspace_id
  if (notification.type === 'content_change' && notification.channel_id) {
    return notification.channel_id
  }
  return notification.channel_id === null ? null : undefined
}

export const notificationKeys = {
  all: ['notifications'] as const,
  forUser: (userId: string) => ['notifications', userId] as const,
  countsPrefix: (userId: string) => ['notifications', userId, 'counts'] as const,
  counts: (userId: string, workspaceId: string | null) =>
    ['notifications', userId, 'counts', workspaceId ?? 'all'] as const,
  byWorkspacePrefix: (userId: string) => ['notifications', userId, 'by-workspace'] as const,
  byWorkspace: (userId: string, sortedIdsKey: string) =>
    ['notifications', userId, 'by-workspace', sortedIdsKey] as const,
  summaryPrefix: (userId: string) => ['notifications', userId, 'summary'] as const,
  summary: (userId: string, workspaceId: string | null) =>
    ['notifications', userId, 'summary', workspaceId ?? 'all'] as const,
  feedPrefix: (userId: string) => ['notifications', userId, 'feed'] as const,
  feed: (userId: string, scope: NotificationFeedScope, workspaceId: string | null, tab: TTab) =>
    [
      'notifications',
      userId,
      'feed',
      scope,
      scope === 'all' ? 'all' : (workspaceId ?? 'all'),
      tab
    ] as const
}
