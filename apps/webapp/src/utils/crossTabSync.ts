const TAB_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

export interface TabSyncOptions<T extends Record<string, unknown>> {
  /** Return `false` to ignore a message without resetting the visibility throttle. */
  onMessage?: (payload: T) => boolean | void
  onVisible?: () => void
  onVisibleThrottleMs?: number
  includeFocus?: boolean
}

export function broadcastTabSignal(channelName: string, payload: Record<string, unknown>): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(channelName)
    channel.postMessage({ ...payload, senderId: TAB_ID })
    channel.close()
  } catch {
    // Blocked in restricted privacy contexts — visibility refresh still converges.
  }
}

export function subscribeTabSync<T extends Record<string, unknown>>(
  channelName: string | null,
  { onMessage, onVisible, onVisibleThrottleMs = 0, includeFocus = false }: TabSyncOptions<T>
): () => void {
  let lastRefreshAt = Date.now()

  const triggerVisible = () => {
    if (!onVisible) return
    if (onVisibleThrottleMs > 0) {
      const now = Date.now()
      if (now - lastRefreshAt < onVisibleThrottleMs) return
      lastRefreshAt = now
    }
    onVisible()
  }

  const handleVisibility = () => {
    if (document.visibilityState === 'visible') triggerVisible()
  }

  if (onVisible && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility)
    if (includeFocus && typeof window !== 'undefined') {
      window.addEventListener('focus', triggerVisible)
    }
  }

  let channel: BroadcastChannel | null = null
  if (channelName && onMessage && typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(channelName)
      channel.onmessage = (event) => {
        const data = event.data as (T & { senderId?: unknown }) | null | undefined
        if (!data || data.senderId === TAB_ID) return
        if (onMessage(data) !== false) lastRefreshAt = Date.now()
      }
    } catch {
      channel = null
    }
  }

  return () => {
    if (onVisible && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility)
      if (includeFocus && typeof window !== 'undefined') {
        window.removeEventListener('focus', triggerVisible)
      }
    }
    channel?.close()
  }
}
