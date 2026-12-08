import { usePadOverlay } from '@services/overlayRegistry'
import { type RefObject, useEffect, useRef, useState } from 'react'

export type PassiveHoverSource = 'pointer' | 'keyboard'

export interface PassiveHoverState<TKey, TValue> {
  key: TKey
  value: TValue
  source: PassiveHoverSource
}

export interface PassiveHoverOverlayOptions<TValue> {
  /** Dwell time before pointer hover opens the overlay. */
  openDelayMs: number
  /** Grace time after pointer leaves the trigger/corridor before closing. `0` closes immediately. */
  closeDelayMs?: number
  /** Disables the host, cancels timers, clears suppression, and unregisters from `overlayRegistry`. */
  disabled?: boolean
  /** Optional liveness predicate (e.g. `anchor.isConnected`) checked during render. */
  isValid?: (value: TValue) => boolean
  /** Elements whose descendants are ignored by capture-phase outside `pointerdown` dismissal. */
  outsideExemptRefs?: ReadonlyArray<RefObject<Node | null>>
  /** When set, capture-phase scroll events affecting this container dismiss the overlay immediately. */
  dismissOnScrollRef?: RefObject<Node | null>
  /** Called synchronously whenever the overlay transitions from open to closed. */
  onClose?: () => void
}

interface SuppressedState<TKey> {
  key: TKey
  pointer: boolean
  focus: boolean
}

export interface HoverTargetOptions<TValue> {
  /** Returns true when an already-open overlay on the same key needs no reopen. */
  isSameValue?: (current: TValue) => boolean
  /** Invoked when dwell completes and opens the overlay. */
  onOpen?: () => void
  /** Invoked when the pointer remains on the already-open key. */
  onRefresh?: () => void
}

export interface PassiveHoverOverlayController<TKey, TValue> {
  /** Current open state, readable synchronously inside event handlers. */
  getOpen: () => PassiveHoverState<TKey, TValue> | null
  /** True while an overlay is open, a dwell timer is pending, or keyboard owns it. */
  isBusy: () => boolean
  /** Reports pointer presence on `key`; handles suppression, immediate scrub close, and dwell. */
  hoverTarget: (
    key: TKey,
    resolveValue: () => TValue | null,
    options?: HoverTargetOptions<TValue>
  ) => void
  /** Reports pointer leaving all triggers; holds while `held` is true, else starts one-shot grace. */
  hoverAway: (options?: { held?: boolean }) => void
  /** Suppresses `key` for pointer hover and dismisses immediately (e.g. pointerdown on trigger). */
  pointerDown: (key: TKey | null) => void
  /** Opens immediately under keyboard ownership unless focus-suppressed on `key`. */
  focusOpen: (key: TKey, value: TValue) => boolean
  /** Upgrades or retains keyboard ownership on the currently open overlay (e.g. focus into card). */
  claimKeyboard: () => void
  /** Clears focus suppression for `key` and releases keyboard ownership if owned by `key` (or any). */
  releaseFocus: (key?: TKey) => void
  /** Dismisses the open overlay (and cancels pending dwell) with optional anti-reopen suppression. */
  dismiss: (options?: { suppressPointer?: boolean; suppressFocus?: boolean }) => void
  /** Unconditionally closes, cancels timers, and clears suppression (disabled, layout switch, vanished anchor). */
  drop: () => void
}

/** Safe `:focus-visible` probe (jsdom and older engines can throw on unsupported pseudo-classes). */
export function isFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return false
  }
}

/**
 * Shared passive hover-overlay host for TOC surfaces (`TocDelegatedTooltip` and `useRailPreview`).
 * Owns open dwell timers, one-shot close grace timers, dual-channel pointer/focus suppression,
 * keyboard ownership priority, `overlayRegistry` passive registration, and document-level
 * Escape / outside-pointer / scroll dismissal.
 */
export function usePassiveHoverOverlay<TKey, TValue = TKey>(
  options: PassiveHoverOverlayOptions<TValue>
): {
  active: PassiveHoverState<TKey, TValue> | null
  isOpen: boolean
  controller: PassiveHoverOverlayController<TKey, TValue>
} {
  const {
    openDelayMs,
    closeDelayMs = 0,
    disabled = false,
    isValid,
    outsideExemptRefs,
    dismissOnScrollRef,
    onClose
  } = options

  const [active, setActiveState] = useState<PassiveHoverState<TKey, TValue> | null>(null)

  const configRef = useRef({ openDelayMs, closeDelayMs, onClose })
  configRef.current = { openDelayMs, closeDelayMs, onClose }

  const outsideRefsRef = useRef(outsideExemptRefs)
  outsideRefsRef.current = outsideExemptRefs

  const [controller] = useState<PassiveHoverOverlayController<TKey, TValue>>(() => {
    let open: PassiveHoverState<TKey, TValue> | null = null
    let pointerKey: TKey | null = null
    let pointerHeld = false
    let dwell: { key: TKey; timer: ReturnType<typeof setTimeout> } | null = null
    let grace: ReturnType<typeof setTimeout> | null = null
    let gen = 0
    let suppressed: SuppressedState<TKey> | null = null

    const cancelDwell = () => {
      if (dwell) {
        clearTimeout(dwell.timer)
        dwell = null
      }
    }

    const cancelGrace = () => {
      if (grace) {
        clearTimeout(grace)
        grace = null
      }
    }

    const settleSuppressed = () => {
      if (suppressed && !suppressed.pointer && !suppressed.focus) {
        suppressed = null
      }
    }

    const setOpen = (next: PassiveHoverState<TKey, TValue> | null) => {
      if (next === null && open === null) return
      const wasOpen = open !== null
      open = next
      gen += 1
      pointerHeld = false
      cancelGrace()
      if (wasOpen && next === null) {
        configRef.current.onClose?.()
      }
      setActiveState(next)
    }

    const startGrace = () => {
      if (!open || open.source === 'keyboard') return
      const delay = configRef.current.closeDelayMs
      if (delay <= 0) {
        setOpen(null)
        return
      }
      // Once per exit: continuous pointer movement outside must not push the close back.
      if (grace) return
      const owner = gen
      grace = setTimeout(() => {
        grace = null
        if (owner !== gen || !open || open.source === 'keyboard' || pointerHeld) return
        setOpen(null)
      }, delay)
    }

    const startDwell = (key: TKey, resolveValue: () => TValue | null, onOpen?: () => void) => {
      cancelDwell()
      const timer = setTimeout(() => {
        if (dwell?.timer !== timer) return
        dwell = null
        if (open?.source === 'keyboard' || pointerKey !== key) return
        const value = resolveValue()
        if (value == null) return
        setOpen({ key, value, source: 'pointer' })
        pointerHeld = true
        onOpen?.()
      }, configRef.current.openDelayMs)
      dwell = { key, timer }
    }

    return {
      getOpen: () => open,

      isBusy: () => open !== null || dwell !== null,

      hoverTarget: (key, resolveValue, hoverOptions) => {
        pointerKey = key
        if (suppressed && suppressed.key !== key) {
          suppressed.pointer = false
          settleSuppressed()
        }

        const matchesOpen = open !== null && open.key === key
        pointerHeld = matchesOpen

        // Keyboard focus owns the overlay: pointer scrubbing cannot replace it.
        if (open?.source === 'keyboard') {
          cancelDwell()
          return
        }

        if (matchesOpen && open) {
          const sameValue = hoverOptions?.isSameValue ? hoverOptions.isSameValue(open.value) : true
          if (sameValue) {
            cancelDwell()
            cancelGrace()
            hoverOptions?.onRefresh?.()
            return
          }
        }

        if (open) setOpen(null)

        if (suppressed?.pointer && suppressed.key === key) {
          cancelDwell()
          return
        }

        if (dwell?.key !== key) {
          startDwell(key, resolveValue, hoverOptions?.onOpen)
        }
      },

      hoverAway: (awayOptions) => {
        const held = Boolean(awayOptions?.held)
        pointerKey = null
        if (suppressed) {
          suppressed.pointer = false
          settleSuppressed()
        }
        pointerHeld = held
        cancelDwell()
        if (!open || open.source === 'keyboard') return
        if (held) cancelGrace()
        else startGrace()
      },

      pointerDown: (key) => {
        cancelDwell()
        suppressed = key !== null ? { key, pointer: true, focus: false } : null
        setOpen(null)
      },

      focusOpen: (key, value) => {
        if (suppressed?.focus && suppressed.key === key) return false
        cancelDwell()
        cancelGrace()
        setOpen({ key, value, source: 'keyboard' })
        return true
      },

      claimKeyboard: () => {
        if (!open) return
        cancelDwell()
        cancelGrace()
        if (open.source !== 'keyboard') {
          open = { ...open, source: 'keyboard' }
          setActiveState(open)
        }
      },

      releaseFocus: (key) => {
        if (suppressed && (key === undefined || suppressed.key === key)) {
          suppressed.focus = false
          settleSuppressed()
        }
        if (open?.source === 'keyboard' && (key === undefined || open.key === key)) {
          if (pointerHeld) {
            open = { ...open, source: 'pointer' }
            setActiveState(open)
          } else {
            setOpen(null)
          }
        }
      },

      dismiss: (dismissOptions) => {
        const suppressPointer = dismissOptions?.suppressPointer ?? true
        const suppressFocus = dismissOptions?.suppressFocus ?? false
        cancelDwell()
        if (!open) return
        const id = open.key
        suppressed = {
          key: id,
          pointer: suppressPointer && pointerKey === id,
          focus: suppressFocus
        }
        settleSuppressed()
        setOpen(null)
      },

      drop: () => {
        cancelDwell()
        cancelGrace()
        suppressed = null
        pointerKey = null
        pointerHeld = false
        setOpen(null)
      }
    }
  })

  const isOpen = !disabled && active !== null && (isValid ? isValid(active.value) : true)

  usePadOverlay(isOpen, {
    layer: 'passive',
    dismissOnLayoutSwitch: true,
    dismiss: controller.drop
  })

  // Clear immediately when disabled (e.g. TOC drag or context menu starts).
  useEffect(() => {
    if (disabled) controller.drop()
  }, [disabled, controller])

  // Cancel timers on unmount.
  useEffect(() => {
    return () => controller.drop()
  }, [controller])

  // Bubble-phase Escape dismisses passive overlays after capture-phase Layer 6 sees `hasLayer('passive')`.
  useEffect(() => {
    if (disabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!controller.isBusy()) return
      controller.dismiss({ suppressPointer: true, suppressFocus: false })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [controller, disabled])

  // Optional capture-phase outside pointerdown dismissal (e.g. clicking outside tick rail + preview card).
  const hasOutsideExempt = Boolean(outsideExemptRefs && outsideExemptRefs.length > 0)
  useEffect(() => {
    if (disabled || !isOpen || !hasOutsideExempt) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      const exempt = outsideRefsRef.current
      if (exempt?.some((ref) => ref.current?.contains(target))) return
      controller.dismiss({ suppressPointer: true, suppressFocus: false })
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [controller, disabled, hasOutsideExempt, isOpen])

  // Optional scroll-capture dismissal (e.g. TOC scroll so tooltips never ghost over sticky `TocHeader`).
  useEffect(() => {
    if (disabled || !dismissOnScrollRef) return
    const onScroll = (event: Event) => {
      const root = dismissOnScrollRef.current
      const target = event.target
      if (
        !root ||
        !(target instanceof Node) ||
        (!target.contains(root) && !root.contains(target))
      ) {
        return
      }
      if (controller.isBusy()) controller.drop()
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [controller, disabled, dismissOnScrollRef])

  return { active, isOpen, controller }
}
