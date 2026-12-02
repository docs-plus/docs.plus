import { openOverlayHash, parseOverlayHash } from '@hooks/useHashOverlay'
import { markNotificationReadById } from '@services/notificationClient'
import { openChatFromLink } from '@services/openChatFromLink'
import { padUrl } from '@services/padUrl'
import { useAuthStore } from '@stores'
import { closeChannelOSNotifications, isPushSupported } from '@utils/push-notifications'
import Router, { useRouter } from 'next/router'
import { useEffect, useRef } from 'react'

// The service worker sets it when a push click opens a new window (#312).
const NOTIFICATION_ID_PARAM = 'notification_id'

const markPushNotificationRead = async (notificationId: string) => {
  try {
    await markNotificationReadById(notificationId)
  } catch (err) {
    console.error('Failed to mark notification as read:', err)
  }
}

const handleNotificationClick = async (event: MessageEvent) => {
  if (event.data?.type !== 'NOTIFICATION_CLICK') return
  const { url, notification_id, channel_id } = event.data as {
    url?: string
    notification_id?: string
    channel_id?: string
  }

  if (notification_id) await markPushNotificationRead(notification_id)
  if (channel_id) void closeChannelOSNotifications(channel_id)

  if (!url) return

  let target: URL
  try {
    target = new URL(url, window.location.origin)
  } catch {
    return
  }
  if (target.origin !== window.location.origin) return

  const overlayHash = parseOverlayHash(target.hash)
  const samePathAndSearch =
    target.pathname === window.location.pathname && target.search === window.location.search

  if (overlayHash.overlay && samePathAndSearch) {
    openOverlayHash(overlayHash.overlay, overlayHash.settingsTab ?? undefined)
    return
  }

  const pad = padUrl.read(target.href)
  if (pad) {
    if (pad.chat && pad.slug === padUrl.read()?.slug && !target.hash) {
      // Stays in-app, same as NotificationItem. The id is resolved against this pad.
      void openChatFromLink(pad.chat.linkId, {
        fetchMsgsFromId: pad.chat.messageId,
        scroll2Heading: true
      })
      return
    }
    const nextHref = `${pad.path}${target.hash}`
    const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (nextHref !== currentHref) {
      void Router.push(nextHref)
    }
    return
  }

  const nextHref = `${target.pathname}${target.search}${target.hash}`
  const currentHref = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (nextHref !== currentHref) {
    void Router.push(nextHref)
  }
}

/**
 * Handles a push click: the service worker relays it to an open window, or opens a new
 * window with the id in the URL. Mount once, app-wide.
 */
export function useNotificationClickBridge() {
  const router = useRouter()
  const sessionUserId = useAuthStore((state) => state.session?.id)
  const authLoading = useAuthStore((state) => state.loading)
  // undefined = URL not read yet; null = nothing left to mark.
  const pendingIdRef = useRef<string | null | undefined>(undefined)

  useEffect(() => {
    if (!isPushSupported()) return
    navigator.serviceWorker.addEventListener('message', handleNotificationClick)
    return () => navigator.serviceWorker.removeEventListener('message', handleNotificationClick)
  }, [])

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
      void markPushNotificationRead(notificationId)
    } else if (!authLoading) {
      // Signed out: drop it, so a later sign-in on this page never writes it.
      pendingIdRef.current = null
    }
  }, [router.isReady, sessionUserId, authLoading])
}
