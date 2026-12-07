import { captureMessageOnce } from '@utils/observability'
import { useCallback, useEffect } from 'react'

// captureMessage events carry no `exception`, so instrumentation-client's
// SW_LIFECYCLE_PATTERNS filter (exception-only) never drops these reports.
const reportSwIssue = (kind: string, detail: unknown) =>
  captureMessageOnce(`sw:${kind}`, `sw:${kind}`, {
    level: 'warning',
    tags: { surface: 'service-worker' },
    extra: { detail: detail instanceof Error ? detail.message : String(detail ?? '') }
  })

const HTTPS_OR_HTTP_PREFIX = /^https?:\/\//i

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true
  }
  return false
}

/** Builds `/sw.js` with the configured Supabase origin for push avatar checks. */
export function getServiceWorkerUrl(
  supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL
): string {
  if (typeof supabaseUrl !== 'string') return '/sw.js'
  const trimmed = supabaseUrl.trim()
  if (!trimmed || hasControlOrBackslash(trimmed) || !HTTPS_OR_HTTP_PREFIX.test(trimmed)) {
    return '/sw.js'
  }
  const afterScheme = trimmed.slice(trimmed.indexOf('://') + 3)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (authority.includes('@')) return '/sw.js'

  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return '/sw.js'
    const isHttps = parsed.protocol === 'https:'
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    if (!isHttps && !isLocalHttp) return '/sw.js'
    return `/sw.js?supabaseOrigin=${encodeURIComponent(parsed.origin)}`
  } catch {
    return '/sw.js'
  }
}

/**
 * Registers `/sw.js` in production with the Supabase origin and keeps PWA clients updated.
 * Sends SKIP_WAITING on install and reloads on controllerchange; checks run on load, focus, online, and 10m poll.
 */
const useServiceWorker = () => {
  const activateWaitingWorker = useCallback(() => {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' })
      }
    })
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return

    let disposed = false
    let refreshing = false
    // A first install claims an uncontrolled page (clientsClaim), which also fires
    // controllerchange. Only a worker replacing an existing controller is a deploy.
    let hadController = navigator.serviceWorker.controller !== null

    let activeRegistration: ServiceWorkerRegistration | null = null
    let registeredUpdateFoundHandler: (() => void) | null = null
    const stateChangeHandlers = new Map<ServiceWorker, (event: Event) => void>()

    const handleControllerChange = () => {
      if (!hadController) {
        hadController = true
        return
      }
      if (refreshing) return
      refreshing = true
      console.info('[SW] New version activated, reloading…')
      window.location.reload()
    }

    const handleStateChange = (
      event: Event,
      reg: ServiceWorkerRegistration,
      priorActive: ServiceWorker | null
    ) => {
      if (disposed) return
      const sw = event.target as ServiceWorker
      if (sw.state === 'installed' && navigator.serviceWorker.controller) {
        // There's already a controller → this is an UPDATE, not first install
        console.info('[SW] New version available, activating…')
        activateWaitingWorker()
      }
      if (
        sw.state === 'redundant' &&
        !refreshing &&
        !reg.installing &&
        !reg.waiting &&
        reg.active === priorActive
      ) {
        // Redundant only signals failure when nothing replaced the worker.
        // Back-to-back deploys can activate a successor before this callback runs,
        // leaving installing/waiting null but a CHANGED active worker.
        reportSwIssue('worker-redundant', sw.scriptURL)
      }
      if (sw.state === 'activated' || sw.state === 'redundant') {
        const listener = stateChangeHandlers.get(sw)
        if (listener) {
          sw.removeEventListener('statechange', listener)
          stateChangeHandlers.delete(sw)
        }
      }
    }

    const handleUpdateFound = (reg: ServiceWorkerRegistration) => {
      if (disposed) return
      const newWorker = reg.installing
      if (!newWorker || stateChangeHandlers.has(newWorker)) return
      // Snapshot the active worker so redundant-time can tell a successor
      // (active changed → benign) from a failed install (active unchanged).
      const priorActive = reg.active
      const onStateChange = (event: Event) => handleStateChange(event, reg, priorActive)
      stateChangeHandlers.set(newWorker, onStateChange)
      newWorker.addEventListener('statechange', onStateChange)
    }

    const checkForUpdates = () => {
      navigator.serviceWorker.getRegistration().then((reg) => {
        // A failed check leaves the current worker in control; the next trigger retries.
        if (!disposed && reg) reg.update().catch(() => {})
      })
    }

    // A standalone PWA on iOS/Android never fires 'focus' when it returns from
    // background; visibilitychange is the only reliable foreground signal there.
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdates()
      }
    }

    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', checkForUpdates)
    window.addEventListener('online', checkForUpdates)

    if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_E2E !== 'true') {
      navigator.serviceWorker.register(getServiceWorkerUrl(), { scope: '/' }).catch(() => {})
    }

    navigator.serviceWorker.ready
      .then((reg) => {
        if (disposed) return
        activeRegistration = reg

        // A worker can already be waiting from a previous visit.
        if (reg.waiting) {
          console.info('[SW] Update waiting on load, activating…')
          activateWaitingWorker()
        }

        registeredUpdateFoundHandler = () => handleUpdateFound(reg)
        reg.addEventListener('updatefound', registeredUpdateFoundHandler)
        if (reg.installing) handleUpdateFound(reg)

        reg.update().catch(() => {})
      })
      .catch(() => {})

    const updateInterval = setInterval(checkForUpdates, 10 * 60 * 1000)

    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', checkForUpdates)
      window.removeEventListener('online', checkForUpdates)
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange)
      if (activeRegistration && registeredUpdateFoundHandler) {
        activeRegistration.removeEventListener('updatefound', registeredUpdateFoundHandler)
      }
      for (const [worker, listener] of stateChangeHandlers) {
        worker.removeEventListener('statechange', listener)
      }
      stateChangeHandlers.clear()
      clearInterval(updateInterval)
    }
  }, [activateWaitingWorker])
}

export default useServiceWorker
