import { usePanelFeedSentinel } from '@hooks/usePanelFeedSentinel'
import { type NotificationFeedScope, useNotificationFeed } from '@services/notificationClient'
import type { TNotification, TTab } from '@types'
import { useCallback } from 'react'

export interface UseNotificationPanelFeedOptions {
  scope: NotificationFeedScope
  workspaceId?: string | null
  tab: TTab
}

export interface UseNotificationPanelFeedResult {
  notifications: TNotification[]
  tabCounts: {
    unread: number
    mentions: number
  }
  isLoading: boolean
  isLoadingMore: boolean
  hasMore: boolean
  /** The active tab's first load failed; the panel shows an error state, not the empty one. */
  isError: boolean
  /** Reloads the active tab's first page. */
  retry: () => void
  sentinelRef: (node: HTMLDivElement | null) => void
}

export function useNotificationPanelFeed({
  scope,
  workspaceId = null,
  tab
}: UseNotificationPanelFeedOptions): UseNotificationPanelFeedResult {
  const {
    notifications,
    tabCounts,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    isError,
    fetchNextPage,
    refetch
  } = useNotificationFeed({
    scope,
    workspaceId,
    tab
  })

  const loadMore = useCallback(() => {
    if (isFetchingNextPage || !hasNextPage || isLoading) return
    void fetchNextPage()
  }, [isFetchingNextPage, hasNextPage, isLoading, fetchNextPage])

  const retry = useCallback(() => {
    void refetch()
  }, [refetch])

  const sentinelRef = usePanelFeedSentinel({
    hasMore: hasNextPage,
    isLoadingMore: isFetchingNextPage,
    loadMore
  })

  return {
    notifications,
    tabCounts,
    isLoading,
    isLoadingMore: isFetchingNextPage,
    hasMore: hasNextPage,
    isError,
    retry,
    sentinelRef
  }
}
