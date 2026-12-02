import * as toast from '@components/toast'
import { pushDevice, type PushErrorCode, type SubscribeResult } from '@services/pushDevice'
import { useAuthStore } from '@stores'
import { useCallback, useEffect, useSyncExternalStore } from 'react'

export type { PushErrorCode, SubscribeResult }

interface UsePushNotificationsReturn {
  isSupported: boolean
  permission: NotificationPermission | 'unsupported'
  isSubscribed: boolean
  isLoading: boolean
  /** True until the first subscription check ends; a later subscribe does not set it again. */
  isChecking: boolean
  error: string | null
  errorCode: PushErrorCode | null
  isRecoverable: boolean
  /** Reads the latest synchronous error after `subscribe()` / `unsubscribe()` settles. */
  getLastError: () => string | null
  subscribe: () => Promise<SubscribeResult>
  unsubscribe: () => Promise<boolean>
}

export function usePushNotifications(): UsePushNotificationsReturn {
  const userId = useAuthStore((s) => s.profile?.id)
  const snapshot = useSyncExternalStore(
    pushDevice.subscribeStore,
    pushDevice.getSnapshot,
    pushDevice.getServerSnapshot
  )

  useEffect(() => {
    pushDevice.syncForUser(userId)
  }, [userId])

  const subscribe = useCallback(() => pushDevice.subscribe(), [])

  const unsubscribe = useCallback(async () => {
    const ok = await pushDevice.unsubscribe()
    if (!ok) {
      toast.Error(
        pushDevice.getSnapshot().error || 'Couldn’t turn off push notifications. Please try again.'
      )
    }
    return ok
  }, [])

  const getLastError = useCallback(() => pushDevice.getSnapshot().error, [])

  return {
    ...snapshot,
    getLastError,
    subscribe,
    unsubscribe
  }
}

export default usePushNotifications
