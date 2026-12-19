import { useAuthStore } from '@stores'
import { useQuery } from '@tanstack/react-query'
import type { NotificationPreferences } from '@types'

import { getNotificationPreferences } from '../api/rpc/getNotificationPreferences'

/** Keyed by user, so one person never sees another's cached settings. */
export const notificationPreferencesKey = (userId: string | undefined) =>
  ['notification-preferences', userId] as const

export async function fetchNotificationPreferences(): Promise<NotificationPreferences> {
  const { data, error } = await getNotificationPreferences()
  if (error) throw error
  return (data ?? {}) as NotificationPreferences
}

/** The owner's saved preferences. `useProfileSync` invalidates it when any client saves. */
export function useNotificationPreferences() {
  const userId = useAuthStore((state) => state.profile?.id)
  return useQuery({
    queryKey: notificationPreferencesKey(userId),
    queryFn: fetchNotificationPreferences,
    enabled: !!userId,
    retry: 1
  })
}

/** Whether AI provenance badges (`via Claude`, `via AI`) show in Chat and History. Defaults on. */
export function useShowAiLabels(): boolean {
  const userId = useAuthStore((state) => state.profile?.id)
  const { data } = useQuery({
    queryKey: notificationPreferencesKey(userId),
    queryFn: fetchNotificationPreferences,
    enabled: !!userId,
    retry: 1,
    select: (prefs) => prefs.show_ai_labels !== false
  })
  return data ?? true
}
