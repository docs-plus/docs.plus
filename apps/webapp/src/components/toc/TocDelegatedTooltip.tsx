import { useOverlayTransition } from '@components/ui/useOverlayTransition'
import {
  arrow,
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useFloating
} from '@floating-ui/react'
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

import {
  isFocusVisible,
  useDwellTimer,
  usePassiveHoverOverlay
} from './hooks/usePassiveHoverOverlay'

const TOOLTIP_HOVER_OPEN_DELAY_MS = 200
const ARROW = {
  top: { side: 'bottom', rotate: 'rotate-[225deg]' },
  right: { side: 'left', rotate: 'rotate-[315deg]' },
  bottom: { side: 'top', rotate: 'rotate-45' },
  left: { side: 'right', rotate: 'rotate-[135deg]' }
} as const

type TooltipSide = keyof typeof ARROW

function toTooltipSide(value: string | undefined): TooltipSide {
  if (value === 'top' || value === 'right' || value === 'bottom' || value === 'left') return value
  return 'right'
}

type DelegatedTipState = {
  anchor: HTMLElement
  text: string
  placement: TooltipSide
  source: 'hover' | 'focus'
  describedEl?: HTMLElement
}

function readAnchorTip(anchor: HTMLElement, describedEl?: HTMLElement) {
  const text = anchor.isConnected ? anchor.dataset.tocTip?.trim() : undefined
  if (!text) return null
  return {
    anchor,
    text,
    placement: toTooltipSide(anchor.dataset.tocTipPlacement),
    describedEl
  }
}

function resolveTip(target: EventTarget | null, root: HTMLElement, describedEl?: HTMLElement) {
  if (!(target instanceof Element) || target.closest('.avatar-group')) return null
  const anchor = target.closest<HTMLElement>('[data-toc-tip]')
  return anchor && root.contains(anchor) ? readAnchorTip(anchor, describedEl) : null
}

const isScrollAffecting = (target: EventTarget | null, root: Node | null) =>
  Boolean(root && target instanceof Node && (target.contains(root) || root.contains(target)))

/**
 * Single O(1) Floating UI tooltip host for all desktop TOC rows and row controls.
 * Keyed by `data-toc-tip`, opacity-only (`openMs: 100`, `closeMs: 0`), triggered by
 * pointer hover and keyboard `:focus-visible`, and dismissed immediately on TOC scroll.
 */
export function TocDelegatedTooltip({
  containerRef,
  disabled
}: {
  containerRef: RefObject<HTMLDivElement | null>
  disabled: boolean
}) {
  const [active, setActiveState] = useState<DelegatedTipState | null>(null)
  const activeRef = useRef<DelegatedTipState | null>(null)
  const suppressedAnchorRef = useRef<HTMLElement | null>(null)
  const arrowRef = useRef<HTMLDivElement>(null)
  const tooltipId = useId()
  const dwell = useDwellTimer<HTMLElement>(TOOLTIP_HOVER_OPEN_DELAY_MS)

  const setActive = useCallback((next: DelegatedTipState | null) => {
    if (Object.is(activeRef.current, next)) return
    activeRef.current = next
    setActiveState(next)
  }, [])

  const isOpen = !disabled && active !== null && active.anchor.isConnected
  const tip = isOpen ? active : null

  usePassiveHoverOverlay(
    isOpen,
    () => {
      if (activeRef.current?.source === 'hover') {
        suppressedAnchorRef.current = activeRef.current.anchor
      }
      setActive(null)
    },
    () => {
      suppressedAnchorRef.current = null
      setActive(null)
    }
  )

  const floating = useFloating({
    placement: tip?.placement ?? 'right',
    strategy: 'fixed',
    open: isOpen,
    elements: { reference: tip?.anchor ?? null },
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({ fallbackAxisSideDirection: 'start', padding: 4 }),
      shift({ padding: 4 }),
      arrow({ element: arrowRef })
    ]
  })

  const { isMounted, styles: transitionStyles } = useOverlayTransition(floating.context, {
    scale: false,
    openMs: 100,
    closeMs: 0
  })

  // Clear state/refs after commit when disabled or when a sibling unmount detached `anchor`.
  useLayoutEffect(() => {
    if (!disabled && (!active || active.anchor.isConnected)) return
    dwell.cancel()
    suppressedAnchorRef.current = null
    setActive(null)
  })

  // Attach `aria-describedby` only while keyboard-focused on a control without an existing one.
  useEffect(() => {
    const el = tip?.describedEl
    if (!el || el.hasAttribute('aria-describedby')) return
    el.setAttribute('aria-describedby', tooltipId)
    return () => {
      if (el.getAttribute('aria-describedby') === tooltipId) el.removeAttribute('aria-describedby')
    }
  }, [tip?.describedEl, tooltipId])

  // Dismiss on TOC scroll strictly while open so tooltips never ghost over sticky `TocHeader`.
  useEffect(() => {
    if (!isOpen) return
    const onScroll = (event: Event) => {
      if (isScrollAffecting(event.target, containerRef.current)) setActive(null)
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [containerRef, isOpen, setActive])

  useEffect(() => {
    const root = containerRef.current
    if (!root || disabled) return

    const canHover = window.matchMedia?.('(hover: hover)').matches !== false
    let dwellScroll = false
    const onDwellScroll = (event: Event) => {
      if (isScrollAffecting(event.target, root)) cancelPending()
    }
    const cancelPending = () => {
      dwell.cancel()
      if (!dwellScroll) return
      dwellScroll = false
      document.removeEventListener('scroll', onDwellScroll, true)
    }
    const clearHover = () => {
      suppressedAnchorRef.current = null
      cancelPending()
      if (activeRef.current?.source === 'hover') setActive(null)
    }

    const onPointerOver = (event: PointerEvent) => {
      const cur = activeRef.current
      if (cur && !cur.anchor.isConnected) {
        setActive(null)
      } else if (cur?.source === 'focus') {
        cancelPending()
        return
      }
      const hit = resolveTip(event.target, root)
      if (suppressedAnchorRef.current !== hit?.anchor) suppressedAnchorRef.current = null
      if (!hit) {
        clearHover()
        return
      }
      if (
        suppressedAnchorRef.current === hit.anchor ||
        dwell.key() === hit.anchor ||
        (cur?.anchor === hit.anchor && cur.text === hit.text)
      ) {
        return
      }
      cancelPending()
      if (cur?.source === 'hover') setActive(null)
      dwellScroll = true
      document.addEventListener('scroll', onDwellScroll, { capture: true, passive: true })
      dwell.schedule(hit.anchor, () => {
        cancelPending()
        const fresh = readAnchorTip(hit.anchor)
        if (fresh && activeRef.current?.source !== 'focus') setActive({ ...fresh, source: 'hover' })
      })
    }

    const onPointerDown = (event: PointerEvent) => {
      suppressedAnchorRef.current = resolveTip(event.target, root)?.anchor ?? null
      cancelPending()
      if (activeRef.current) setActive(null)
    }

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement) || !isFocusVisible(target)) return
      const hit = resolveTip(target, root, target)
      cancelPending()
      if (hit) setActive({ ...hit, source: 'focus' })
      else if (activeRef.current?.source === 'focus') setActive(null)
    }

    const ac = new AbortController()
    const opts = { signal: ac.signal }
    if (canHover) {
      root.addEventListener('pointerover', onPointerOver, opts)
      root.addEventListener('pointerleave', clearHover, opts)
    }
    root.addEventListener('pointerdown', onPointerDown, opts)
    root.addEventListener('focusin', onFocusIn, opts)
    root.addEventListener(
      'focusout',
      () => {
        if (activeRef.current?.source === 'focus') setActive(null)
      },
      opts
    )
    return () => {
      cancelPending()
      suppressedAnchorRef.current = null
      ac.abort()
    }
  }, [containerRef, disabled, dwell, setActive])

  if (!isMounted || !tip) return null

  const { side, rotate } = ARROW[toTooltipSide(floating.placement.split('-')[0])]
  const arrowData = floating.middlewareData.arrow

  return (
    <FloatingPortal>
      <div
        ref={floating.refs.setFloating}
        id={tooltipId}
        role="tooltip"
        style={{ ...floating.floatingStyles, ...transitionStyles }}
        className="bg-neutral text-neutral-content rounded-field pointer-events-none z-50 max-w-[250px] px-2 py-1 text-xs shadow-[var(--shadow-tooltip)]">
        {tip.text}
        <div
          ref={arrowRef}
          style={{
            left: arrowData?.x != null ? `${arrowData.x}px` : '',
            top: arrowData?.y != null ? `${arrowData.y}px` : '',
            [side]: '-2px'
          }}
          className={`bg-neutral absolute h-2 w-2 ${rotate}`}
        />
      </div>
    </FloatingPortal>
  )
}
