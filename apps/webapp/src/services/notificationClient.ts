import {
  getNotificationsSummary,
  getPaginatedLastReadNotifications,
  getUnreadCountsByWorkspace,
  getUnreadNotificationCounts,
  getUnreadNotificationsPaginated,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  markNotificationAsUnread
} from '@api'
import * as toast from '@components/toast'
import { useAuthStore } from '@stores'
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import type { TNotification, TNotificationSummary, TTab } from '@types'
import { writeAppBadge } from '@utils/appBadge'
import { useCallback, useEffect, useMemo } from 'react'

import {
  applyMarkAllRead,
  applyOptimisticSingleRead,
  clearAllLocalMutations,
  clearLocalMutation,
  findCachedNotificationById,
  invalidateFeedTabs,
  type MutationSnapshot,
  restoreSnapshot,
  trackLocalMutation
} from './notifications/cache'
import {
  EMPTY_COUNTS,
  NOTIFICATION_PAGE_SIZE,
  type NotificationCountsMode,
  type NotificationFeedPage,
  type NotificationFeedScope,
  notificationKeys,
  POLL_THROTTLE_MS,
  totalNotificationCount
} from './notifications/keys'
import {
  acquireNotificationRealtime,
  broadcastNotificationsChanged,
  subscribeNotificationPollSync,
  teardownAllNotificationRealtime
} from './notifications/realtime'

export {
  isDirectNotificationType,
  type NotificationFeedScope,
  notificationKeys
} from './notifications/keys'

let boundQueryClient: QueryClient | null = null

export function bindNotificationQueryClient(queryClient: QueryClient): () => void {
  boundQueryClient = queryClient
  return () => {
    if (boundQueryClient === queryClient) boundQueryClient = null
  }
}

async function fetchUnreadCountsOrThrow(workspaceId: string | null) {
  const counts = await getUnreadNotificationCounts({ workspaceId })
  if (counts === null) throw new Error('Failed to fetch unread notification counts')
  return counts
}

async function fetchSummaryOrThrow(workspaceId: string | null): Promise<TNotificationSummary> {
  const { data, error } = await getNotificationsSummary({ workspaceId })
  if (error) throw error
  if (!data) throw new Error('No data returned from notifications_summary')
  const summary = (Array.isArray(data) ? data[0] : data) as TNotificationSummary
  return {
    unread_count: Number(summary.unread_count ?? 0),
    unread_mention_count: Number(summary.unread_mention_count ?? 0),
    last_unread: Array.isArray(summary.last_unread) ? summary.last_unread : [],
    last_unread_mention: Array.isArray(summary.last_unread_mention)
      ? summary.last_unread_mention
      : []
  }
}

async function fetchUnreadPage(workspaceId: string | null, page: number, tab: TTab) {
  const { data, error } = await getUnreadNotificationsPaginated({
    workspaceId,
    page,
    size: NOTIFICATION_PAGE_SIZE,
    type: tab === 'Mentions' ? 'mention' : null
  })
  if (error) throw error
  return Array.isArray(data) ? (data as TNotification[]) : []
}

export function useNotificationCounts({
  workspaceId = null,
  mode = 'realtime',
  enabled = true
}: { workspaceId?: string | null; mode?: NotificationCountsMode; enabled?: boolean } = {}) {
  const userId = useAuthStore((s) => s.profile?.id)
  const queryClient = useQueryClient()
  const activeUserId = enabled ? userId : undefined
  const wsId = workspaceId || null
  const staleTime = mode === 'poll' ? POLL_THROTTLE_MS : 10_000

  const accountQuery = useQuery({
    queryKey: activeUserId
      ? notificationKeys.counts(activeUserId, null)
      : (['notifications', 'anon', 'counts', 'all'] as const),
    queryFn: () => fetchUnreadCountsOrThrow(null),
    enabled: Boolean(activeUserId),
    staleTime,
    retry: 1
  })

  const workspaceQuery = useQuery({
    queryKey:
      activeUserId && wsId
        ? notificationKeys.counts(activeUserId, wsId)
        : (['notifications', 'anon', 'counts', 'workspace'] as const),
    queryFn: () => fetchUnreadCountsOrThrow(wsId),
    enabled: Boolean(activeUserId && wsId),
    staleTime,
    retry: 1
  })

  useEffect(() => {
    if (!activeUserId || accountQuery.isError || !accountQuery.data) return
    writeAppBadge(totalNotificationCount(accountQuery.data))
  }, [activeUserId, accountQuery.data, accountQuery.isError])

  useEffect(() => {
    if (!activeUserId) return
    return mode === 'realtime'
      ? acquireNotificationRealtime(queryClient, activeUserId)
      : subscribeNotificationPollSync(queryClient, activeUserId)
  }, [activeUserId, mode, queryClient])

  const { refetch: refetchAccount } = accountQuery
  const { refetch: refetchWorkspace } = workspaceQuery
  const refetch = useCallback(async () => {
    if (!activeUserId) return
    await Promise.all(wsId ? [refetchAccount(), refetchWorkspace()] : [refetchAccount()])
  }, [activeUserId, refetchAccount, refetchWorkspace, wsId])

  const account = accountQuery.data ?? EMPTY_COUNTS
  return {
    account,
    workspace: wsId ? (workspaceQuery.data ?? EMPTY_COUNTS) : account,
    isLoading:
      Boolean(activeUserId) &&
      (accountQuery.isPending || (Boolean(wsId) && workspaceQuery.isPending)),
    isError: accountQuery.isError || (Boolean(wsId) && workspaceQuery.isError),
    refetch
  }
}

export function useNotificationFeed({
  scope,
  workspaceId = null,
  tab,
  enabled = true
}: {
  scope: NotificationFeedScope
  workspaceId?: string | null
  tab: TTab
  enabled?: boolean
}) {
  const userId = useAuthStore((s) => s.profile?.id)
  const queryClient = useQueryClient()
  const effectiveWs = scope === 'all' ? null : workspaceId || null
  const isQueryEnabled = enabled && Boolean(userId) && (scope === 'all' || Boolean(effectiveWs))

  const summaryKey = userId
    ? notificationKeys.summary(userId, effectiveWs)
    : (['notifications', 'anon', 'summary', 'all'] as const)
  const summaryQuery = useQuery({
    queryKey: summaryKey,
    queryFn: () => fetchSummaryOrThrow(effectiveWs),
    enabled: isQueryEnabled,
    staleTime: 10_000,
    retry: 1
  })

  const feedKey = userId
    ? notificationKeys.feed(userId, scope, effectiveWs, tab)
    : (['notifications', 'anon', 'feed', scope, 'all', tab] as const)
  const feedQuery = useInfiniteQuery<
    NotificationFeedPage,
    Error,
    InfiniteData<NotificationFeedPage, number>,
    typeof feedKey,
    number
  >({
    queryKey: feedKey,
    initialPageParam: 1,
    enabled: isQueryEnabled,
    staleTime: 10_000,
    retry: 1,
    queryFn: async ({ pageParam }) => {
      if (!userId) return { items: [], hasMore: false }
      if (tab === 'Read') {
        const { data, error } = await getPaginatedLastReadNotifications(
          userId,
          effectiveWs,
          pageParam,
          NOTIFICATION_PAGE_SIZE
        )
        if (error) throw error
        const items = Array.isArray(data) ? (data as TNotification[]) : []
        return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE }
      }
      if (pageParam === 1) {
        const summary = await queryClient.fetchQuery({
          queryKey: summaryKey,
          queryFn: () => fetchSummaryOrThrow(effectiveWs),
          staleTime: 10_000
        })
        const items = tab === 'Mentions' ? summary.last_unread_mention : summary.last_unread
        const total = tab === 'Mentions' ? summary.unread_mention_count : summary.unread_count
        if (items.length < NOTIFICATION_PAGE_SIZE && total > items.length) {
          const fallback = await fetchUnreadPage(effectiveWs, 1, tab)
          return {
            items: fallback,
            hasMore: fallback.length >= NOTIFICATION_PAGE_SIZE && total > fallback.length
          }
        }
        return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE && total > items.length }
      }
      const items = await fetchUnreadPage(effectiveWs, pageParam, tab)
      return { items, hasMore: items.length >= NOTIFICATION_PAGE_SIZE }
    },
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length + 1 : undefined)
  })

  const notifications = useMemo(() => {
    const seen = new Set<string>()
    const merged: TNotification[] = []
    for (const page of feedQuery.data?.pages ?? []) {
      for (const item of page.items) {
        if (item?.id && !seen.has(item.id)) {
          seen.add(item.id)
          merged.push(item)
        }
      }
    }
    return merged
  }, [feedQuery.data])

  const { refetch: refetchSummary } = summaryQuery
  const { refetch: refetchFeed, fetchNextPage } = feedQuery
  const refetch = useCallback(async () => {
    if (isQueryEnabled) await Promise.all([refetchSummary(), refetchFeed()])
  }, [isQueryEnabled, refetchSummary, refetchFeed])

  return {
    notifications,
    tabCounts: {
      unread: summaryQuery.data?.unread_count ?? 0,
      mentions: summaryQuery.data?.unread_mention_count ?? 0
    },
    isLoading: isQueryEnabled && feedQuery.isPending,
    isFetchingNextPage: feedQuery.isFetchingNextPage,
    hasNextPage: Boolean(feedQuery.hasNextPage),
    isError: feedQuery.isError,
    fetchNextPage,
    refetch
  }
}

export function useUnreadCountsByWorkspace(
  workspaceIds: string[],
  options?: { enabled?: boolean }
) {
  const userId = useAuthStore((s) => s.profile?.id)
  const uniqueSortedIds = useMemo(
    () => Array.from(new Set(workspaceIds.filter(Boolean))).sort(),
    [workspaceIds]
  )
  const idsKey = uniqueSortedIds.join(',')
  const enabled = (options?.enabled ?? true) && Boolean(userId) && uniqueSortedIds.length > 0

  const query = useQuery({
    queryKey: userId
      ? notificationKeys.byWorkspace(userId, idsKey)
      : (['notifications', 'anon', 'by-workspace', idsKey] as const),
    queryFn: () => getUnreadCountsByWorkspace(uniqueSortedIds),
    enabled,
    staleTime: POLL_THROTTLE_MS,
    retry: 1
  })

  return {
    countsByWorkspace: query.data ?? {},
    isLoading: enabled && query.isPending,
    isError: query.isError,
    refetch: query.refetch
  }
}

function useSingleNotificationReadMutation(direction: 'read' | 'unread') {
  const queryClient = useQueryClient()
  const isRead = direction === 'read'
  const skip = (n: TNotification) => (isRead ? n.readed_at != null : n.readed_at == null)

  return useMutation<void, Error, TNotification, MutationSnapshot | undefined>({
    mutationFn: async (notification) => {
      if (skip(notification)) return
      if (isRead) await markNotificationAsRead(notification.id)
      else await markNotificationAsUnread(notification.id)
    },
    onMutate: async (notification) => {
      const userId = useAuthStore.getState().profile?.id
      if (skip(notification) || !userId) return undefined
      trackLocalMutation(notification.id)
      await queryClient.cancelQueries({ queryKey: notificationKeys.forUser(userId) })
      const previousQueries = queryClient.getQueriesData({
        queryKey: notificationKeys.forUser(userId)
      })
      applyOptimisticSingleRead(queryClient, userId, notification, direction)
      return { userId, previousQueries }
    },
    onError: (_err, notification, snapshot) => {
      clearLocalMutation(notification.id)
      restoreSnapshot(queryClient, snapshot)
      toast.Error(
        isRead ? 'Couldn’t mark notification as read.' : 'Couldn’t mark notification as unread.'
      )
    },
    onSuccess: (_data, notification, snapshot) => {
      const userId = snapshot?.userId ?? useAuthStore.getState().profile?.id
      if (skip(notification) || !userId) return
      broadcastNotificationsChanged(userId)
      if (!isRead) {
        void queryClient.invalidateQueries({ queryKey: notificationKeys.summaryPrefix(userId) })
      }
      invalidateFeedTabs(queryClient, userId, isRead ? ['Read'] : ['Unread', 'Mentions'])
    }
  })
}

export const useMarkNotificationRead = () => useSingleNotificationReadMutation('read')
export const useMarkNotificationUnread = () => useSingleNotificationReadMutation('unread')

export function useMarkAllNotificationsRead(defaultWorkspaceId: string | null = null) {
  const queryClient = useQueryClient()

  return useMutation<number, Error, string | null | undefined, MutationSnapshot | undefined>({
    mutationFn: async (overrideWs) => {
      const target = (overrideWs === undefined ? defaultWorkspaceId : overrideWs) ?? null
      const { data } = await markAllNotificationsAsRead(target)
      return Number(data ?? 0)
    },
    onMutate: async (overrideWs) => {
      const userId = useAuthStore.getState().profile?.id
      if (!userId) return undefined
      const target = (overrideWs === undefined ? defaultWorkspaceId : overrideWs) || null
      await queryClient.cancelQueries({ queryKey: notificationKeys.forUser(userId) })
      const previousQueries = queryClient.getQueriesData({
        queryKey: notificationKeys.forUser(userId)
      })
      applyMarkAllRead(queryClient, userId, target)
      return { userId, previousQueries }
    },
    onError: (_err, _vars, snapshot) => {
      restoreSnapshot(queryClient, snapshot)
      toast.Error('Couldn’t mark notifications as read.')
    },
    onSuccess: (_count, _vars, snapshot) => {
      const userId = snapshot?.userId ?? useAuthStore.getState().profile?.id
      if (!userId) return
      broadcastNotificationsChanged(userId)
      void queryClient.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
    }
  })
}

export async function markNotificationReadById(notificationId: string): Promise<void> {
  if (!notificationId) return
  const userId = useAuthStore.getState().profile?.id
  const qc = boundQueryClient
  trackLocalMutation(notificationId)

  if (qc && userId) {
    const cached = findCachedNotificationById(qc, userId, notificationId)
    if (cached && cached.readed_at == null) {
      applyOptimisticSingleRead(qc, userId, cached, 'read')
    }
  }

  try {
    await markNotificationAsRead(notificationId)
    if (userId) {
      broadcastNotificationsChanged(userId)
      void qc?.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
    }
  } catch (error) {
    clearLocalMutation(notificationId)
    if (userId) void qc?.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
    throw error
  }
}

export function resetNotificationClient(queryClientOverride?: QueryClient): void {
  clearAllLocalMutations()
  teardownAllNotificationRealtime()
  ;(queryClientOverride ?? boundQueryClient)?.removeQueries({ queryKey: notificationKeys.all })
  writeAppBadge(0)
}
