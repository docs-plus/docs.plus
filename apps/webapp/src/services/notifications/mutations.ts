import { markAllNotificationsAsRead, markNotificationAsRead, markNotificationAsUnread } from '@api'
import * as toast from '@components/toast'
import { useAuthStore } from '@stores'
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import type { TNotification } from '@types'

import {
  applyMarkAllRead,
  applyOptimisticSingleRead,
  clearLocalMutation,
  findCachedNotificationById,
  invalidateFeedTabs,
  type MutationSnapshot,
  restoreSnapshot,
  trackLocalMutation
} from './cache'
import { notificationKeys } from './keys'
import { broadcastNotificationsChanged } from './realtime'

type SingleReadDirection = 'read' | 'unread'

const shouldSkipSingleRead = (n: TNotification, direction: SingleReadDirection): boolean =>
  direction === 'read' ? n.readed_at != null : n.readed_at == null

/**
 * Shared optimistic read/unread pipeline with rollback snapshot, local-echo suppression,
 * cross-tab broadcast, and surgical tab invalidation.
 */
async function runOptimisticSingleRead(
  queryClient: QueryClient,
  options: {
    notificationId: string
    optimisticRow: TNotification | null
    direction: SingleReadDirection
    invalidateAllOnMiss: boolean
  }
): Promise<void> {
  const { notificationId, optimisticRow, direction, invalidateAllOnMiss } = options
  const isRead = direction === 'read'
  const userId = useAuthStore.getState().profile?.id

  trackLocalMutation(notificationId)

  let snapshot: MutationSnapshot | undefined
  if (userId && optimisticRow) {
    await queryClient.cancelQueries({ queryKey: notificationKeys.forUser(userId) })
    const previousQueries = queryClient.getQueriesData({
      queryKey: notificationKeys.forUser(userId)
    })
    applyOptimisticSingleRead(queryClient, userId, optimisticRow, direction)
    snapshot = { userId, previousQueries }
  }

  try {
    if (isRead) await markNotificationAsRead(notificationId)
    else await markNotificationAsUnread(notificationId)

    const settledUserId = snapshot?.userId ?? useAuthStore.getState().profile?.id
    if (!settledUserId) return

    broadcastNotificationsChanged(settledUserId)
    if (invalidateAllOnMiss) {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.forUser(settledUserId) })
    } else {
      if (!isRead) {
        void queryClient.invalidateQueries({
          queryKey: notificationKeys.summaryPrefix(settledUserId)
        })
      }
      invalidateFeedTabs(queryClient, settledUserId, isRead ? ['Read'] : ['Unread', 'Mentions'])
    }
  } catch (error) {
    clearLocalMutation(notificationId)
    if (snapshot) {
      restoreSnapshot(queryClient, snapshot)
    } else if (invalidateAllOnMiss && userId) {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
    }
    throw error
  }
}

export function useSingleNotificationReadMutation(direction: SingleReadDirection) {
  const queryClient = useQueryClient()
  const isRead = direction === 'read'

  return useMutation<void, Error, TNotification>({
    mutationFn: async (notification) => {
      if (shouldSkipSingleRead(notification, direction)) return
      await runOptimisticSingleRead(queryClient, {
        notificationId: notification.id,
        optimisticRow: notification,
        direction,
        invalidateAllOnMiss: false
      })
    },
    onError: () => {
      toast.Error(
        isRead ? 'Couldn’t mark notification as read.' : 'Couldn’t mark notification as unread.'
      )
    }
  })
}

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

/** Surgical invalidation: optimistic patch + rollback snapshot + invalidate ONLY `['Read']` on cache hit; invalidate counts+feeds only on cold-tab miss. */
export async function markNotificationReadById(
  queryClient: QueryClient,
  notificationId: string
): Promise<void> {
  if (!notificationId) return
  const userId = useAuthStore.getState().profile?.id
  const cached = userId ? findCachedNotificationById(queryClient, userId, notificationId) : null

  await runOptimisticSingleRead(queryClient, {
    notificationId,
    optimisticRow: cached && cached.readed_at == null ? cached : null,
    direction: 'read',
    invalidateAllOnMiss: !cached
  })
}
