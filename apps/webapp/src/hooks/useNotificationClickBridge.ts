import { notifications, type PushClickPayload } from '@services/notifications'
import { padUrl } from '@services/padUrl'
import { useAuthStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
import { isPushSupported } from '@utils/push-notifications'
import Router, { useRouter } from 'next/router'
import { useEffect, useRef } from 'react'

// The service worker sets it when a push click opens a new window (#312).
const NOTIFICATION_ID_PARAM = 'notification_id'

/**
 * Handles a push click: the service worker relays it to an open window, or opens a new
 * window with the id in the URL. Mount once inside `AppQueryClientRoot`'s `providers` slot.
 */
export function useNotificationClickBridge() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const sessionUserId = useAuthStore((state) => state.session?.id)
  const authLoading = useAuthStore((state) => state.loading)
  // undefined = URL not read yet; null = nothing left to mark.
  const pendingIdRef = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (!isPushSupported()) return
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'NOTIFICATION_CLICK') return
      void notifications.openFromPush(queryClient, event.data as PushClickPayload)
    }
    navigator.serviceWorker.addEventListener('message', handleMessage)
    return () => navigator.serviceWorker.removeEventListener('message', handleMessage)
  }, [queryClient])

  useEffect(() => {
    if (!router.isReady) return
    if (pendingIdRef.current === undefined) {
      const url = new URL(window.location.href)
      pendingIdRef.current = url.searchParams.get(NOTIFICATION_ID_PARAM)
      if (pendingIdRef.current) {
        // Strip before the session wait, so Share never copies the id.
        url.searchParams.delete(NOTIFICATION_ID_PARAM)
        const pad = padUrl.read(url.href)
        const nextHref = pad ? `${pad.path}${url.hash}` : `${url.pathname}${url.search}${url.hash}`
        if (nextHref) void Router.replace(nextHref, undefined, { shallow: true })
      }
    }
    const notificationId = pendingIdRef.current
    if (!notificationId) return
    if (sessionUserId) {
      pendingIdRef.current = null
      void notifications.markReadById(queryClient, notificationId).catch((err) => {
        console.error('Failed to mark notification as read:', err)
      })
    } else if (!authLoading) {
      // Signed out: drop it, so a later sign-in on this page never writes it.
      pendingIdRef.current = null
    }
  }, [router.isReady, sessionUserId, authLoading, queryClient])
}
