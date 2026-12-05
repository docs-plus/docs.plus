import type { UnreadNotificationCounts } from '@api'
import type { TNotification, TTab } from '@types'

import { isDirectNotificationType } from './kinds'

export { isDirectNotificationType }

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

export function totalNotificationCount(bucket: NotificationCountsBucket): number {
  return bucket.direct + bucket.passive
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

function isNotificationTab(value: unknown): value is TTab {
  return value === 'Unread' || value === 'Mentions' || value === 'Read'
}

function isNotificationFeedScope(value: unknown): value is NotificationFeedScope {
  return value === 'workspace' || value === 'all'
}

export function parseCountsKey(
  queryKey: readonly unknown[]
): { userId: string; scopeKey: string } | null {
  if (
    queryKey[0] !== 'notifications' ||
    typeof queryKey[1] !== 'string' ||
    queryKey[2] !== 'counts' ||
    typeof queryKey[3] !== 'string'
  ) {
    return null
  }
  return { userId: queryKey[1], scopeKey: queryKey[3] }
}

export function isAccountCountsKey(queryKey: readonly unknown[], userId: string): boolean {
  const parsed = parseCountsKey(queryKey)
  return parsed !== null && parsed.userId === userId && parsed.scopeKey === 'all'
}

export function parseSummaryKey(
  queryKey: readonly unknown[]
): { userId: string; scopeKey: string } | null {
  if (
    queryKey[0] !== 'notifications' ||
    typeof queryKey[1] !== 'string' ||
    queryKey[2] !== 'summary' ||
    typeof queryKey[3] !== 'string'
  ) {
    return null
  }
  return { userId: queryKey[1], scopeKey: queryKey[3] }
}

export function parseFeedKey(
  queryKey: readonly unknown[]
): { userId: string; scope: NotificationFeedScope; scopeWs: string; tab: TTab } | null {
  if (
    queryKey[0] !== 'notifications' ||
    typeof queryKey[1] !== 'string' ||
    queryKey[2] !== 'feed' ||
    !isNotificationFeedScope(queryKey[3]) ||
    typeof queryKey[4] !== 'string' ||
    !isNotificationTab(queryKey[5])
  ) {
    return null
  }
  return { userId: queryKey[1], scope: queryKey[3], scopeWs: queryKey[4], tab: queryKey[5] }
}
