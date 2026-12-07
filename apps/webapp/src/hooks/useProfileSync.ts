import { useAuthStore } from '@stores'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import type { Profile } from '@types'
import { broadcastTabSignal, subscribeTabSync } from '@utils/crossTabSync'
import { privateTopicHub } from '@utils/supabase/subscribePrivateTopic'
import isEqual from 'lodash/isEqual'
import pick from 'lodash/pick'
import { useEffect } from 'react'

import { updateNotificationPreferences } from '../api/rpc/updateNotificationPreferences'
import { getUserById } from '../api/users/getUserById'
import {
  fetchNotificationPreferences,
  notificationPreferencesKey
} from './useNotificationPreferences'

// The columns `users_profile_changed` watches, minus the private preferences.
// `status` stays local: it is this tab's own presence.
const SYNCED_FIELDS = [
  'username',
  'full_name',
  'display_name',
  'avatar_url',
  'avatar_updated_at',
  'profile_data'
] as const

const PROFILE_SYNC_CHANNEL = 'docsplus-profile-sync'
const VISIBILITY_THROTTLE_MS = 30_000

/** Notifies non-document tabs (e.g. Home `/`) that profile or notification settings changed. */
export function broadcastProfileSync(userId: string): void {
  broadcastTabSignal(PROFILE_SYNC_CHANNEL, { type: 'profile_changed', userId })
}

// Users whose saved timezone this tab already checked. A failed save is forgotten so a later mount retries.
const timezoneCheckedUsers = new Set<string>()

/** Clears per-tab timezone memoization on `SIGNED_OUT`. */
export function resetProfileSyncState(): void {
  timezoneCheckedUsers.clear()
}

/**
 * Saved settings with no `timezone` run digests on UTC. Write the browser's IANA zone once,
 * on first sign-in, and never overwrite a zone the user (or another device) already chose.
 */
async function captureBrowserTimezone(
  userId: string,
  queryClient: QueryClient,
  isStale: () => boolean
): Promise<void> {
  if (timezoneCheckedUsers.has(userId)) return
  timezoneCheckedUsers.add(userId)
  try {
    const saved = await queryClient.fetchQuery({
      queryKey: notificationPreferencesKey(userId),
      queryFn: fetchNotificationPreferences,
      staleTime: 30_000
    })
    if (isStale()) {
      timezoneCheckedUsers.delete(userId)
      return
    }
    if (saved.timezone) return
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof timezone !== 'string' || !timezone.trim()) return
    const { error } = await updateNotificationPreferences({ timezone })
    if (error) throw error
    void queryClient.invalidateQueries({ queryKey: notificationPreferencesKey(userId) })
  } catch {
    timezoneCheckedUsers.delete(userId)
  }
}

export interface UseProfileSyncOptions {
  /** Only document routes open the `profile:<uid>` Realtime topic; Home uses zero sockets. */
  documentShell?: boolean
}

/**
 * Keeps the signed-in profile and notification settings current across tabs and devices.
 *
 * - Document routes (`documentShell: true`): subscribes to `profile:<uid>` via `privateTopicHub`
 *   and refreshes on 30 s throttled `visibilitychange` (live Realtime already pushes instant updates).
 * - Non-document routes (`documentShell: false`, e.g. Home `/`): opens ZERO Supabase Realtime
 *   WebSockets; uses `BroadcastChannel` plus 30 s throttled `visibilitychange`.
 */
export function useProfileSync({ documentShell = false }: UseProfileSyncOptions = {}) {
  const userId = useAuthStore((state) => state.profile?.id)
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    void captureBrowserTimezone(userId, queryClient, () => cancelled)
    return () => {
      cancelled = true
    }
  }, [userId, queryClient])

  useEffect(() => {
    if (!userId) return
    let stale = false
    let latestRefresh = 0

    // The echo of an earlier save can land before a later save's answer and briefly show
    // the earlier value; that save's own answer and echo then settle it.
    const refresh = async () => {
      const run = ++latestRefresh
      void queryClient.invalidateQueries({ queryKey: notificationPreferencesKey(userId) })
      const { data } = await getUserById(userId)
      const current = useAuthStore.getState().profile
      // Two quick signals can answer out of order; only the newest read may write.
      if (stale || run !== latestRefresh || !data || current?.id !== userId) return
      const fresh = pick(data, SYNCED_FIELDS) as Partial<Profile>
      if (isEqual(pick(current, SYNCED_FIELDS), fresh)) return
      useAuthStore.getState().setProfile({ ...current, ...fresh })
    }

    const unsubscribeTopic = documentShell
      ? privateTopicHub.subscribe(`profile:${userId}`, {
          events: {
            profile_changed: () => {
              broadcastProfileSync(userId)
              void refresh()
            }
          }
        })
      : null

    const unsubscribeTabSync = subscribeTabSync<{ userId?: string }>(
      documentShell ? null : PROFILE_SYNC_CHANNEL,
      {
        onMessage: (data) => {
          if (data.userId !== userId) return false
          void refresh()
          return true
        },
        onVisible: () => void refresh(),
        onVisibleThrottleMs: VISIBILITY_THROTTLE_MS
      }
    )

    return () => {
      stale = true
      unsubscribeTabSync()
      unsubscribeTopic?.()
    }
  }, [userId, queryClient, documentShell])
}
