import { useEffect, useState } from 'react'

type AnnounceListener = (message: string) => void

const listeners = new Set<AnnounceListener>()

/**
 * Announces a status update to screen readers through the single polite app-level
 * live region mounted in `_app.tsx` (outside `.ProseMirror` and away from per-badge
 * `aria-live` chatter).
 */
export function announcePolite(message: string): void {
  const trimmed = message.trim()
  if (!trimmed) return
  for (const listener of listeners) {
    listener(trimmed)
  }
}

const CLEAR_ANNOUNCEMENT_MS = 5000

export function AppLiveAnnouncer() {
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    let rafId: number | null = null
    let clearTimerId: ReturnType<typeof setTimeout> | null = null

    const onAnnounce: AnnounceListener = (message) => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (clearTimerId !== null) clearTimeout(clearTimerId)

      // Clear first so identical consecutive announcements still trigger AT re-reads.
      setAnnouncement('')
      rafId = requestAnimationFrame(() => {
        rafId = null
        setAnnouncement(message)
        clearTimerId = setTimeout(() => {
          clearTimerId = null
          setAnnouncement('')
        }, CLEAR_ANNOUNCEMENT_MS)
      })
    }

    listeners.add(onAnnounce)
    return () => {
      listeners.delete(onAnnounce)
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (clearTimerId !== null) clearTimeout(clearTimerId)
    }
  }, [])

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {announcement}
    </div>
  )
}
