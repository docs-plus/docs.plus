import {
  getNotificationsSummary,
  getUnreadCountsByWorkspace,
  getUnreadNotificationCounts,
  getUnreadNotificationsPaginated
} from '@api'
import { useAuthStore } from '@stores'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { TNotification, TNotificationSummary, TTab } from '@types'
import type { PrivateTopicSubscriber } from '@utils/supabase/subscribePrivateTopic'
import { useCallback, useEffect, useMemo } from 'react'

import {
  EMPTY_COUNTS,
  NOTIFICATION_PAGE_SIZE,
  type NotificationCountsMode,
  notificationKeys,
  POLL_THROTTLE_MS
} from './keys'
import { acquireNotificationRealtime, subscribeNotificationPollSync } from './realtime'

export async function fetchUnreadCountsOrThrow(workspaceId: string | null) {
  const counts = await getUnreadNotificationCounts({ workspaceId })
  if (counts === null) throw new Error('Failed to fetch unread notification counts')
  return counts
}

export async function fetchSummaryOrThrow(
  workspaceId: string | null
): Promise<TNotificationSummary> {
  const { data, error } = await getNotificationsSummary({ workspaceId })
  if (error) throw error
  const summary = Array.isArray(data) ? data[0] : data
  if (!summary) throw new Error('No data returned from notifications_summary')
  return {
    unread_count: Number(summary.unread_count ?? 0),
    unread_mention_count: Number(summary.unread_mention_count ?? 0),
    last_unread: Array.isArray(summary.last_unread) ? summary.last_unread : [],
    last_unread_mention: Array.isArray(summary.last_unread_mention)
      ? summary.last_unread_mention
      : []
  }
}

export async function fetchUnreadPage(
  workspaceId: string | null,
  page: number,
  tab: TTab
): Promise<TNotification[]> {
  const { data, error } = await getUnreadNotificationsPaginated({
    workspaceId,
    page,
    size: NOTIFICATION_PAGE_SIZE,
    type: tab === 'Mentions' ? 'mention' : null
  })
  if (error) throw error
  return Array.isArray(data) ? data : []
}

export function useNotificationCounts({
  workspaceId = null,
  mode = 'realtime',
  enabled = true,
  realtimeSubscriber
}: {
  workspaceId?: string | null
  mode?: NotificationCountsMode
  enabled?: boolean
  realtimeSubscriber?: PrivateTopicSubscriber
} = {}) {
  const userId = useAuthStore((s) => s.profile?.id)
  const queryClient = useQueryClient()
  const activeUserId = enabled ? userId : undefined
  const wsId = workspaceId || null
  const staleTime = mode === 'poll' ? POLL_THROTTLE_MS : 10_000

  const accountQuery = useQuery({
    queryKey: notificationKeys.counts(activeUserId ?? 'anon', null),
    queryFn: () => fetchUnreadCountsOrThrow(null),
    enabled: Boolean(activeUserId),
    staleTime,
    retry: 1
  })

  const workspaceQuery = useQuery({
    queryKey: notificationKeys.counts(activeUserId ?? 'anon', wsId || 'workspace'),
    queryFn: () => fetchUnreadCountsOrThrow(wsId),
    enabled: Boolean(activeUserId && wsId),
    staleTime,
    retry: 1
  })

  useEffect(() => {
    if (!activeUserId) return
    return mode === 'realtime'
      ? acquireNotificationRealtime(queryClient, activeUserId, realtimeSubscriber)
      : subscribeNotificationPollSync(queryClient, activeUserId)
  }, [activeUserId, mode, queryClient, realtimeSubscriber])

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

export function useWorkspaceNotificationCounts(
  workspaceIds: readonly string[],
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
    queryKey: notificationKeys.byWorkspace(userId ?? 'anon', idsKey),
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
