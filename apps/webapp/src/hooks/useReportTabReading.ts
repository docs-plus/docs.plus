import type { HocuspocusProvider } from '@hocuspocus/provider'
import { useEffect } from 'react'

// Matches READING_MSG in the collaboration server's occupancy extension.
const READING_MSG = 'reading'

/**
 * Tells the server whether this tab can be seen, so a background tab never moves
 * Last left forward. Sent after each sync, because a reconnect starts a new
 * server-side session that assumes a visible tab. Also sends a final reading
 * heartbeat on clean `pagehide` so visible 10–14 s visits advance `readAt` from
 * real client signals without dead-socket server heuristics.
 */
const useReportTabReading = (provider: HocuspocusProvider) => {
  useEffect(() => {
    const send = (visible: boolean) => {
      try {
        provider.sendStateless(JSON.stringify({ msg: READING_MSG, visible }))
      } catch {
        // Socket may already be closing during page teardown.
      }
    }
    const report = () => {
      send(document.visibilityState === 'visible')
    }
    const onPageHide = () => {
      if (document.visibilityState === 'visible') send(false)
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) report()
    }

    provider.on('synced', report)
    document.addEventListener('visibilitychange', report)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    if (provider.isSynced) report()
    return () => {
      provider.off('synced', report)
      document.removeEventListener('visibilitychange', report)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [provider])
}

export default useReportTabReading
