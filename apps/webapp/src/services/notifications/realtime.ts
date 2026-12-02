import type { QueryClient } from '@tanstack/react-query'
import { broadcastTabSignal, subscribeTabSync } from '@utils/crossTabSync'
import { privateTopicHub, type PrivateTopicStatus } from '@utils/supabase/subscribePrivateTopic'

import { applyCountDelta, wasRecentlyMutatedLocally } from './cache'
import {
  notificationKeys,
  NOTIFICATIONS_SYNC_CHANNEL,
  POLL_THROTTLE_MS,
  resolveNotificationWorkspaceId
} from './keys'

const REFETCH_DEBOUNCE_MS = 200

type NotificationBroadcastRecord = {
  id: string
  type?: string | null
  readed_at?: string | null
  channel_id?: string | null
}

type NotificationBroadcastPayload = {
  payload?: {
    event?: 'INSERT' | 'UPDATE' | 'DELETE'
    workspace_id?: string | null
    record?: NotificationBroadcastRecord | null
    old_record?: NotificationBroadcastRecord | null
  }
}

type RealtimeBinding = {
  refCount: number
  debounceTimer: ReturnType<typeof setTimeout> | null
  pendingFullRefresh: boolean
  pendingFeedRefresh: boolean
  hadErrorOrDisconnect: boolean
  teardown: () => void
}

const realtimeBindings = new Map<string, RealtimeBinding>()

function resolveBroadcastWorkspaceId(
  record: NotificationBroadcastRecord,
  workspaceId: string | null | undefined
): string | null | undefined {
  return resolveNotificationWorkspaceId({
    workspace_id: workspaceId,
    channel_id: record.channel_id ?? null,
    type: record.type ?? ''
  })
}

export function broadcastNotificationsChanged(userId: string): void {
  broadcastTabSignal(NOTIFICATIONS_SYNC_CHANNEL, { type: 'notifications-changed', userId })
}

export function acquireNotificationRealtime(queryClient: QueryClient, userId: string): () => void {
  let binding = realtimeBindings.get(userId)
  if (!binding) {
    const state: RealtimeBinding = {
      refCount: 0,
      debounceTimer: null,
      pendingFullRefresh: false,
      pendingFeedRefresh: false,
      hadErrorOrDisconnect: false,
      teardown: () => {}
    }

    const scheduleRefresh = (kind: 'all' | 'feeds') => {
      if (kind === 'all') state.pendingFullRefresh = true
      else state.pendingFeedRefresh = true

      if (state.debounceTimer != null) clearTimeout(state.debounceTimer)
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null
        const full = state.pendingFullRefresh
        const feedsOnly = state.pendingFeedRefresh
        state.pendingFullRefresh = false
        state.pendingFeedRefresh = false

        if (full) {
          void queryClient.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
        } else if (feedsOnly) {
          void queryClient.invalidateQueries({ queryKey: notificationKeys.summaryPrefix(userId) })
          void queryClient.invalidateQueries({ queryKey: notificationKeys.feedPrefix(userId) })
        }
      }, REFETCH_DEBOUNCE_MS)
    }

    const unsubscribeHub = privateTopicHub.subscribe(`notifications:${userId}`, {
      events: {
        INSERT: (raw) => {
          const payload = (raw as NotificationBroadcastPayload | undefined)?.payload
          const record = payload?.record
          if (!payload || !record || record.readed_at != null) return
          const wsId = resolveBroadcastWorkspaceId(record, payload.workspace_id)
          applyCountDelta(queryClient, userId, record.type, wsId, 1)
          scheduleRefresh('feeds')
        },
        UPDATE: (raw) => {
          const payload = (raw as NotificationBroadcastPayload | undefined)?.payload
          const oldRecord = payload?.old_record
          const newRecord = payload?.record
          if (!payload || !oldRecord || !newRecord) return
          if (wasRecentlyMutatedLocally(newRecord.id)) return

          const wsId = resolveBroadcastWorkspaceId(newRecord, payload.workspace_id)
          if (!oldRecord.readed_at && newRecord.readed_at) {
            applyCountDelta(queryClient, userId, newRecord.type, wsId, -1)
            scheduleRefresh('feeds')
          } else if (oldRecord.readed_at && !newRecord.readed_at) {
            applyCountDelta(queryClient, userId, newRecord.type, wsId, 1)
            scheduleRefresh('feeds')
          }
        },
        DELETE: (raw) => {
          const payload = (raw as NotificationBroadcastPayload | undefined)?.payload
          const oldRecord = payload?.old_record
          if (!payload || !oldRecord || oldRecord.readed_at != null) return
          if (wasRecentlyMutatedLocally(oldRecord.id)) return
          const wsId = resolveBroadcastWorkspaceId(oldRecord, payload.workspace_id)
          applyCountDelta(queryClient, userId, oldRecord.type, wsId, -1)
          scheduleRefresh('feeds')
        },
        BULK_READ: () => {
          scheduleRefresh('all')
        }
      },
      onStatus: (status: PrivateTopicStatus) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          state.hadErrorOrDisconnect = true
          scheduleRefresh('all')
        } else if (status === 'SUBSCRIBED' && state.hadErrorOrDisconnect) {
          state.hadErrorOrDisconnect = false
          scheduleRefresh('all')
        }
      }
    })

    const unsubscribeVisible = subscribeTabSync(null, {
      onVisible: () => scheduleRefresh('all')
    })

    state.teardown = () => {
      if (state.debounceTimer != null) {
        clearTimeout(state.debounceTimer)
        state.debounceTimer = null
      }
      unsubscribeVisible()
      unsubscribeHub()
    }

    binding = state
    realtimeBindings.set(userId, binding)
  }

  binding.refCount++
  let active = true
  return () => {
    if (!active) return
    active = false
    const current = realtimeBindings.get(userId)
    if (!current) return
    current.refCount = Math.max(0, current.refCount - 1)
    if (current.refCount === 0) {
      realtimeBindings.delete(userId)
      current.teardown()
    }
  }
}

export function subscribeNotificationPollSync(
  queryClient: QueryClient,
  userId: string
): () => void {
  return subscribeTabSync<{ userId?: string }>(NOTIFICATIONS_SYNC_CHANNEL, {
    onMessage: (data) => {
      if (data.userId !== userId) return false
      void queryClient.invalidateQueries({ queryKey: notificationKeys.forUser(userId) })
      return true
    },
    onVisible: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.countsPrefix(userId) })
      void queryClient.invalidateQueries({ queryKey: notificationKeys.byWorkspacePrefix(userId) })
    },
    onVisibleThrottleMs: POLL_THROTTLE_MS,
    includeFocus: true
  })
}

export function teardownAllNotificationRealtime(): void {
  for (const [userId, binding] of realtimeBindings) {
    realtimeBindings.delete(userId)
    binding.teardown()
  }
}
