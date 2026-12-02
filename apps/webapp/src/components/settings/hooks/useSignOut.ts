import { signOut } from '@api'
import * as toast from '@components/toast'
import { clearAllComposerDrafts } from '@db/messageComposerDB'
import { clearMediaSession } from '@hooks/mediaSession'
import { useAuthStore } from '@stores'
import { isPushSupported, unregisterPushSubscription } from '@utils/push-notifications'
import { supabaseClient } from '@utils/supabase'
import { useState } from 'react'

import { flushPendingPreferenceWrites } from '../utils/pendingPreferenceWrites'
import { consumeSettingsTakeoverEntry } from './useSettingsOpener'

export const useSignOut = () => {
  const [isLoading, setIsLoading] = useState(false)

  const handleSignOut = async () => {
    setIsLoading(true)
    await flushPendingPreferenceWrites()
    // Before signOut, because the RPC needs a live session. The next person on this browser
    // then gets no pushes for this account. Without permission no live subscription is left.
    if (isPushSupported() && Notification.permission === 'granted') {
      await unregisterPushSubscription(useAuthStore.getState().profile?.id)
    }
    const { error } = await signOut()
    if (error) {
      // A failed global sign-out keeps the session (auth-js 2.119). Stay in that case,
      // or the reload below would hide the toast.
      const { data } = await supabaseClient.auth.getSession()
      if (data.session) {
        toast.Error('Couldn’t sign out. Try again.')
        setIsLoading(false)
        return
      }
    }
    // After signOut, so a failed sign-out keeps Private media loading. Awaited before
    // the reload, for 3 s at most. A failure does not stop the sign-out.
    await clearMediaSession(AbortSignal.timeout(3000))
    // After signOut, so a failed sign-out keeps the drafts. The four keys are no longer
    // written; this removes them from browsers that still hold them.
    await clearAllComposerDrafts()
    try {
      for (const key of ['docId', 'padName', 'slug', 'title']) localStorage.removeItem(key)
    } catch {
      // Blocked storage holds no keys to remove.
    }
    // The returning-person row survives sign-out, or it would almost never appear.
    // "Not you?" on that row drops it.
    // Consume the takeover's history entry first, or back after reload re-lands on it.
    await consumeSettingsTakeoverEntry()
    window.location.assign(window.location.pathname)
  }

  return {
    isLoading,
    handleSignOut
  }
}
