import { usePadOverlay } from '@services/overlayRegistry'
import { useEffect, useRef, useState } from 'react'

/** Safe `:focus-visible` probe (jsdom and older engines can throw on unsupported pseudo-classes). */
export function isFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return false
  }
}

/** Self-cleaning keyed dwell timer shared by TOC passive hover overlays. */
export function useDwellTimer<TKey>(delayMs: number) {
  const delayRef = useRef(delayMs)
  delayRef.current = delayMs
  const [dwell] = useState(() => {
    let pending: { key: TKey; timer: ReturnType<typeof setTimeout> } | null = null
    const cancel = () => {
      if (pending) clearTimeout(pending.timer)
      pending = null
    }
    return {
      schedule: (key: TKey, onReady: () => void) => {
        cancel()
        const timer = setTimeout(() => {
          if (pending?.timer !== timer) return
          pending = null
          onReady()
        }, delayRef.current)
        pending = { key, timer }
      },
      cancel,
      key: () => pending?.key ?? null,
      isPending: () => pending !== null
    }
  })
  useEffect(() => dwell.cancel, [dwell])
  return dwell
}

/**
 * Registers a passive TOC hover overlay with `overlayRegistry` and listens for bubble-phase
 * Escape strictly while `open` (after capture-phase Full Chat Layer 6 sees `hasLayer('passive')`).
 */
export function usePassiveHoverOverlay(open: boolean, onEscape: () => void, onDrop = onEscape) {
  const handlersRef = useRef({ onEscape, onDrop })
  handlersRef.current = { onEscape, onDrop }

  usePadOverlay(open, {
    layer: 'passive',
    dismissOnLayoutSwitch: true,
    dismiss: () => handlersRef.current.onDrop()
  })

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handlersRef.current.onEscape()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])
}
