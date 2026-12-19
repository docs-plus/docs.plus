/**
 * Router-dependent hooks that can't run during SSG.
 * Mounted inside `AppQueryClientRoot`'s persistent `providers` slot so `/` <-> `/<slug>`
 * never remounts auth/push/sync listeners and hooks can call `useQueryClient()` directly.
 */

import { AppShortcutsHost } from '@components/AppShortcutsHost'
import { flushPendingWrites, performMaintenanceCleanup } from '@db/messageComposerDB'
import { useCatchUserPresences } from '@hooks/useCatchUserPresences'
import { useHandleUserStatus } from '@hooks/useHandleUserStatus'
import { useInitialSteps } from '@hooks/useInitialSteps'
import { useNotificationClickBridge } from '@hooks/useNotificationClickBridge'
import { useOnAuthStateChange } from '@hooks/useOnAuthStateChange'
import useServiceWorker from '@hooks/useServiceWorker'
import { useVisualViewportCssSync } from '@hooks/useVisualViewportCssSync'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { getRoutePolicy } from '@utils/routePolicy'
import { getSupabasePublishableKey } from '@utils/supabase/key'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/router'
import { useEffect, useLayoutEffect } from 'react'

// Mounted only on signed-in document routes so Home `/` and anonymous visits never load push prompt UI.
const NotificationPromptCard = dynamic(() => import('@components/NotificationPromptCard'), {
  ssr: false
})

interface AppProvidersProps {
  isMobileInitial: boolean
  isAuthServiceAvailable?: boolean
}

export default function AppProviders({
  isMobileInitial,
  isAuthServiceAvailable
}: AppProvidersProps) {
  const router = useRouter()
  const policy = getRoutePolicy(router.pathname)
  const { documentShell } = policy
  const isSignedIn = useAuthStore(selectIsSignedIn)

  useLayoutEffect(() => {
    const available = isAuthServiceAvailable ?? Boolean(getSupabasePublishableKey())
    useStore.getState().setWorkspaceSetting('isAuthServiceAvailable', available)
  }, [isAuthServiceAvailable])

  useVisualViewportCssSync({ mode: policy.viewportMode })

  useServiceWorker()
  useNotificationClickBridge()
  useOnAuthStateChange()
  useCatchUserPresences(documentShell)
  useHandleUserStatus(documentShell)
  useInitialSteps(isMobileInitial, documentShell)

  useEffect(() => {
    if (!router.isReady || !documentShell) return
    performMaintenanceCleanup().catch(() => {
      // Silently fail - cleanup is best-effort
    })
  }, [router, router.isReady, documentShell])

  // Mobile browsers often fire neither beforeunload nor unload. These two events are the
  // last reliable moment to write a debounced chat draft to IndexedDB.
  useEffect(() => {
    const flushDrafts = () => {
      try {
        flushPendingWrites()
      } catch {
        // Losing one draft is better than breaking the page-hide path.
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushDrafts()
    }

    window.addEventListener('pagehide', flushDrafts)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      window.removeEventListener('pagehide', flushDrafts)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  return (
    <>
      {documentShell && isSignedIn ? <NotificationPromptCard /> : null}
      <AppShortcutsHost />
    </>
  )
}
