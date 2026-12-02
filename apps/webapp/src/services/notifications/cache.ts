import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query'
import type { TNotification, TNotificationSummary, TTab } from '@types'
import { writeAppBadge } from '@utils/appBadge'

import {
  EMPTY_COUNTS,
  isDirectNotificationType,
  type NotificationCountsBucket,
  type NotificationFeedPage,
  type NotificationFeedScope,
  notificationKeys,
  resolveNotificationWorkspaceId,
  totalNotificationCount
} from './keys'

const LOCAL_MUTATION_TTL_MS = 5_000
const EMPTY_SUMMARY: TNotificationSummary = {
  unread_count: 0,
  unread_mention_count: 0,
  last_unread: [],
  last_unread_mention: []
}
const EMPTY_FEED: InfiniteData<NotificationFeedPage, number> = {
  pageParams: [1],
  pages: [{ items: [], hasMore: false }]
}

/** Expiry map skipping duplicate Realtime echoes without timers. */
const recentlyMutatedIds = new Map<string, number>()

export function trackLocalMutation(id: string): void {
  const now = Date.now()
  for (const [k, exp] of recentlyMutatedIds) if (exp <= now) recentlyMutatedIds.delete(k)
  recentlyMutatedIds.set(id, now + LOCAL_MUTATION_TTL_MS)
}

export const clearLocalMutation = (id: string) => {
  recentlyMutatedIds.delete(id)
}

export const clearAllLocalMutations = () => {
  recentlyMutatedIds.clear()
}

export function wasRecentlyMutatedLocally(id: string): boolean {
  const exp = recentlyMutatedIds.get(id)
  if (exp == null) return false
  if (exp <= Date.now()) {
    recentlyMutatedIds.delete(id)
    return false
  }
  return true
}

export type MutationSnapshot = {
  userId: string
  previousQueries: [QueryKey, unknown][]
}

export function syncBadgeFromCache(qc: QueryClient, userId: string): void {
  const account = qc.getQueryData<NotificationCountsBucket>(notificationKeys.counts(userId, null))
  if (account) writeAppBadge(totalNotificationCount(account))
}

export function restoreSnapshot(qc: QueryClient, snapshot: MutationSnapshot | undefined): void {
  if (!snapshot) return
  for (const [queryKey, data] of snapshot.previousQueries) qc.setQueryData(queryKey, data)
  syncBadgeFromCache(qc, snapshot.userId)
}

function adjustBucket(
  prev: NotificationCountsBucket | undefined,
  key: 'direct' | 'passive',
  delta: number
): NotificationCountsBucket | undefined {
  if (!prev) return prev
  const next = Math.max(0, prev[key] + delta)
  return next === prev[key] ? prev : { ...prev, [key]: next }
}

/**
 * Applies a +/-1 count delta to account counts, matching workspace caches, and `by-workspace` maps.
 * Pass `null` ONLY for account-wide rows (`channel_id == null`); pass `undefined` when unknown.
 */
export function applyCountDelta(
  qc: QueryClient,
  userId: string,
  notificationType: string | null | undefined,
  workspaceId: string | null | undefined,
  delta: 1 | -1
): void {
  const bucketKey = isDirectNotificationType(notificationType) ? 'direct' : 'passive'

  for (const [queryKey, data] of qc.getQueriesData<NotificationCountsBucket>({
    queryKey: notificationKeys.countsPrefix(userId)
  })) {
    if (!data) continue
    const scopeKey = queryKey[3] as string | undefined
    const matches =
      scopeKey === 'all' ||
      workspaceId === null ||
      (typeof workspaceId === 'string' && scopeKey === workspaceId)
    if (!matches) continue
    const next = adjustBucket(data, bucketKey, delta)
    if (next && next !== data) qc.setQueryData(queryKey, next)
  }

  if (typeof workspaceId === 'string') {
    for (const [queryKey, map] of qc.getQueriesData<Record<string, NotificationCountsBucket>>({
      queryKey: notificationKeys.byWorkspacePrefix(userId)
    })) {
      if (!map) continue
      const existing = map[workspaceId] ?? EMPTY_COUNTS
      const next = adjustBucket(existing, bucketKey, delta)
      if (next && next !== existing) qc.setQueryData(queryKey, { ...map, [workspaceId]: next })
    }
  }

  syncBadgeFromCache(qc, userId)
}

export function applyOptimisticSingleRead(
  qc: QueryClient,
  userId: string,
  notification: TNotification,
  direction: 'read' | 'unread'
): void {
  const isRead = direction === 'read'
  const delta: 1 | -1 = isRead ? -1 : 1
  const rowWs = resolveNotificationWorkspaceId(notification)
  const tabs: readonly TTab[] = isRead ? ['Unread', 'Mentions'] : ['Read']

  applyCountDelta(qc, userId, notification.type, rowWs, delta)

  for (const [queryKey, data] of qc.getQueriesData<InfiniteData<NotificationFeedPage, number>>({
    queryKey: notificationKeys.feedPrefix(userId)
  })) {
    if (!data || !tabs.includes(queryKey[5] as TTab)) continue
    let changed = false
    const pages = data.pages.map((page) => {
      const items = page.items.filter((item) => item.id !== notification.id)
      if (items.length === page.items.length) return page
      changed = true
      return { ...page, items }
    })
    if (changed) qc.setQueryData(queryKey, { ...data, pages })
  }

  for (const [queryKey, summary] of qc.getQueriesData<TNotificationSummary>({
    queryKey: notificationKeys.summaryPrefix(userId)
  })) {
    if (!summary) continue
    const scopeKey = queryKey[3] as string | undefined
    const matches =
      scopeKey === 'all' ||
      rowWs === null ||
      (typeof rowWs === 'string' && scopeKey === rowWs) ||
      summary.last_unread.some((item) => item.id === notification.id)
    if (!matches) continue

    qc.setQueryData<TNotificationSummary>(queryKey, {
      ...summary,
      unread_count: Math.max(0, summary.unread_count + delta),
      unread_mention_count:
        notification.type === 'mention'
          ? Math.max(0, summary.unread_mention_count + delta)
          : summary.unread_mention_count,
      last_unread: isRead
        ? summary.last_unread.filter((item) => item.id !== notification.id)
        : summary.last_unread,
      last_unread_mention: isRead
        ? summary.last_unread_mention.filter((item) => item.id !== notification.id)
        : summary.last_unread_mention
    })
  }
}

const matchesWorkspaceMarkAll = (item: TNotification, workspaceId: string) => {
  const rowWs = resolveNotificationWorkspaceId(item)
  return rowWs === workspaceId || rowWs === null
}

/** Optimistically clears cached counts, summaries (including `All docs`), and unread feeds. */
export function applyMarkAllRead(qc: QueryClient, userId: string, targetWs: string | null): void {
  const wsBucket = targetWs
    ? qc.getQueryData<NotificationCountsBucket>(notificationKeys.counts(userId, targetWs))
    : undefined
  const wsSummary = targetWs
    ? qc.getQueryData<TNotificationSummary>(notificationKeys.summary(userId, targetWs))
    : undefined

  // 1. Counts + badge
  if (!targetWs) {
    for (const [queryKey] of qc.getQueriesData<NotificationCountsBucket>({
      queryKey: notificationKeys.countsPrefix(userId)
    })) {
      qc.setQueryData(queryKey, { ...EMPTY_COUNTS })
    }
    writeAppBadge(0)
  } else {
    qc.setQueryData(notificationKeys.counts(userId, targetWs), { ...EMPTY_COUNTS })
    const account = qc.getQueryData<NotificationCountsBucket>(notificationKeys.counts(userId, null))
    if (account && wsBucket) {
      const next: NotificationCountsBucket = {
        direct: Math.max(0, account.direct - wsBucket.direct),
        passive: Math.max(0, account.passive - wsBucket.passive)
      }
      qc.setQueryData(notificationKeys.counts(userId, null), next)
      writeAppBadge(totalNotificationCount(next))
    }
  }

  // 2. By-workspace maps
  for (const [queryKey, map] of qc.getQueriesData<Record<string, NotificationCountsBucket>>({
    queryKey: notificationKeys.byWorkspacePrefix(userId)
  })) {
    if (!map) continue
    if (!targetWs) {
      const zeroed: Record<string, NotificationCountsBucket> = {}
      for (const id of Object.keys(map)) zeroed[id] = { ...EMPTY_COUNTS }
      qc.setQueryData(queryKey, zeroed)
    } else if (targetWs in map) {
      qc.setQueryData(queryKey, { ...map, [targetWs]: { ...EMPTY_COUNTS } })
    }
  }

  // 3. Summaries (keeping `All docs` summary consistent on single-workspace mark-all)
  if (!targetWs) {
    for (const [queryKey] of qc.getQueriesData<TNotificationSummary>({
      queryKey: notificationKeys.summaryPrefix(userId)
    })) {
      qc.setQueryData(queryKey, { ...EMPTY_SUMMARY })
    }
  } else {
    qc.setQueryData(notificationKeys.summary(userId, targetWs), { ...EMPTY_SUMMARY })
    const allSummary = qc.getQueryData<TNotificationSummary>(notificationKeys.summary(userId, null))
    if (allSummary) {
      const nextUnread = allSummary.last_unread.filter((i) => !matchesWorkspaceMarkAll(i, targetWs))
      const nextMentions = allSummary.last_unread_mention.filter(
        (i) => !matchesWorkspaceMarkAll(i, targetWs)
      )
      const unreadDelta =
        wsSummary?.unread_count ??
        (wsBucket
          ? totalNotificationCount(wsBucket)
          : allSummary.last_unread.length - nextUnread.length)
      const mentionDelta =
        wsSummary?.unread_mention_count ??
        allSummary.last_unread_mention.length - nextMentions.length
      qc.setQueryData<TNotificationSummary>(notificationKeys.summary(userId, null), {
        unread_count: Math.max(0, allSummary.unread_count - unreadDelta),
        unread_mention_count: Math.max(0, allSummary.unread_mention_count - mentionDelta),
        last_unread: nextUnread,
        last_unread_mention: nextMentions
      })
    }
  }

  // 4. Unread & Mentions feeds
  for (const [queryKey, data] of qc.getQueriesData<InfiniteData<NotificationFeedPage, number>>({
    queryKey: notificationKeys.feedPrefix(userId)
  })) {
    if (!data) continue
    const tab = queryKey[5] as TTab | undefined
    if (tab !== 'Unread' && tab !== 'Mentions') continue
    const scope = queryKey[3] as NotificationFeedScope | undefined
    const scopeWs = queryKey[4] as string | undefined
    if (!targetWs || (scope === 'workspace' && scopeWs === targetWs)) {
      qc.setQueryData(queryKey, EMPTY_FEED)
    } else if (scope === 'all') {
      qc.setQueryData<InfiniteData<NotificationFeedPage, number>>(queryKey, {
        ...data,
        pages: data.pages.map((p) => ({
          ...p,
          items: p.items.filter((i) => !matchesWorkspaceMarkAll(i, targetWs))
        }))
      })
    }
  }
}

export function findCachedNotificationById(
  qc: QueryClient,
  userId: string,
  notificationId: string
): TNotification | null {
  for (const [, data] of qc.getQueriesData<InfiniteData<NotificationFeedPage, number>>({
    queryKey: notificationKeys.feedPrefix(userId)
  })) {
    for (const page of data?.pages ?? []) {
      const match = page.items.find((item) => item.id === notificationId)
      if (match) return match
    }
  }
  for (const [, summary] of qc.getQueriesData<TNotificationSummary>({
    queryKey: notificationKeys.summaryPrefix(userId)
  })) {
    const match =
      summary?.last_unread.find((item) => item.id === notificationId) ??
      summary?.last_unread_mention.find((item) => item.id === notificationId)
    if (match) return match
  }
  return null
}

export function invalidateFeedTabs(qc: QueryClient, userId: string, tabs: readonly TTab[]): void {
  void qc.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === 'notifications' &&
      q.queryKey[1] === userId &&
      q.queryKey[2] === 'feed' &&
      tabs.includes(q.queryKey[5] as TTab)
  })
}
