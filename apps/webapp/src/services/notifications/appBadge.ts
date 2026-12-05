import { useAuthStore } from '@stores'
import type { QueryClient } from '@tanstack/react-query'
import { writeAppBadge } from '@utils/appBadge'

import {
  isAccountCountsKey,
  type NotificationCountsBucket,
  notificationKeys,
  totalNotificationCount
} from './keys'

let lastWrittenBadgeCount: number | null = null

export function writeMemoizedAppBadge(count: number): void {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  if (lastWrittenBadgeCount === safeCount) return
  lastWrittenBadgeCount = safeCount
  writeAppBadge(safeCount)
}

/** Single `QueryCache` subscriber mounted once in `AppQueryClientRoot`; memoizes `lastWrittenCount` and owns all `writeAppBadge` calls. */
export function bindNotificationAppBadge(queryClient: QueryClient): () => void {
  const syncAccountCount = () => {
    const userId = useAuthStore.getState().profile?.id
    if (!userId) return
    const account = queryClient.getQueryData<NotificationCountsBucket>(
      notificationKeys.counts(userId, null)
    )
    if (account) writeMemoizedAppBadge(totalNotificationCount(account))
  }

  syncAccountCount()

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return
    const userId = useAuthStore.getState().profile?.id
    if (!userId || !isAccountCountsKey(event.query.queryKey, userId)) return
    if (event.query.state.status === 'error') return
    syncAccountCount()
  })

  return () => {
    unsubscribe()
    lastWrittenBadgeCount = null
  }
}
