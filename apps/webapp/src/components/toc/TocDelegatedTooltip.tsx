import { useOverlayTransition } from '@components/ui/useOverlayTransition'
import {
  arrow,
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  type Placement,
  shift,
  useFloating
} from '@floating-ui/react'
import React, { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

const TOOLTIP_HOVER_OPEN_DELAY_MS = 200
const ALLOWED_PLACEMENTS: ReadonlySet<string> = new Set(['top', 'right', 'bottom', 'left'])

type DelegatedTipState = {
  anchor: HTMLElement
  text: string
  placement: Placement
  source: 'hover' | 'focus'
  describedEl?: HTMLElement
}

function resolveDelegatedTip(
  target: EventTarget | null,
  root: HTMLElement
): { anchor: HTMLElement; text: string; placement: Placement } | null {
  if (!(target instanceof Element)) return null
  // Let AvatarStack keep its own tooltips without double-layering the changed-row tip.
  if (target.closest('.avatar-group')) return null
  const anchor = target.closest<HTMLElement>('[data-toc-tip]')
  if (!anchor || !root.contains(anchor)) return null
  const text = anchor.dataset.tocTip?.trim()
  if (!text) return null
  const rawPlacement = anchor.dataset.tocTipPlacement
  const placement: Placement =
    rawPlacement && ALLOWED_PLACEMENTS.has(rawPlacement) ? (rawPlacement as Placement) : 'right'
  return { anchor, text, placement }
}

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
  const [active, setActive] = useState<DelegatedTipState | null>(null)
  const activeRef = useRef<DelegatedTipState | null>(null)
  const arrowRef = useRef<HTMLDivElement>(null)
  const tooltipId = useId()

  useLayoutEffect(() => {
    activeRef.current = active
  }, [active])

  const isOpen = !disabled && active != null

  const {
    refs,
    floatingStyles,
    context,
    middlewareData,
    placement: finalPlacement
  } = useFloating({
    placement: active?.placement ?? 'right',
    strategy: 'fixed',
    open: isOpen,
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({ fallbackAxisSideDirection: 'start', padding: 4 }),
      shift({ padding: 4 }),
      arrow({ element: arrowRef })
    ]
  })

  const { isMounted, styles: transitionStyles } = useOverlayTransition(context, {
    scale: false,
    openMs: 100,
    closeMs: 0
  })

  useLayoutEffect(() => {
    refs.setReference(active?.anchor ?? null)
  }, [active?.anchor, refs])

  // Clear immediately when drag or context menu starts.
  useEffect(() => {
    if (disabled && activeRef.current) setActive(null)
  }, [disabled])

  // Attach `aria-describedby` only while keyboard-focused on a control without an existing one.
  useEffect(() => {
    const el = isOpen ? active?.describedEl : undefined
    if (!el || el.hasAttribute('aria-describedby')) return
    el.setAttribute('aria-describedby', tooltipId)
    return () => {
      if (el.getAttribute('aria-describedby') === tooltipId) {
        el.removeAttribute('aria-describedby')
      }
    }
  }, [active?.describedEl, isOpen, tooltipId])

  useEffect(() => {
    const root = containerRef.current
    if (!root || disabled) return

    const canHover =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(hover: hover)').matches
        : true

    let openTimer: ReturnType<typeof setTimeout> | null = null
    let pendingAnchor: HTMLElement | null = null
    let suppressedAnchor: HTMLElement | null = null

    const cancelPending = () => {
      if (openTimer) {
        clearTimeout(openTimer)
        openTimer = null
      }
      pendingAnchor = null
    }

    const onPointerOver = (event: PointerEvent) => {
      if (!canHover) return
      const hit = resolveDelegatedTip(event.target, root)
      if (!hit) {
        suppressedAnchor = null
        cancelPending()
        if (activeRef.current?.source === 'hover') setActive(null)
        return
      }
      if (suppressedAnchor && suppressedAnchor !== hit.anchor) suppressedAnchor = null
      if (suppressedAnchor === hit.anchor) return
      if (activeRef.current?.anchor === hit.anchor && activeRef.current.text === hit.text) return
      if (pendingAnchor === hit.anchor) return

      cancelPending()
      if (activeRef.current?.source === 'hover') setActive(null)
      pendingAnchor = hit.anchor
      openTimer = setTimeout(() => {
        openTimer = null
        pendingAnchor = null
        if (!hit.anchor.isConnected) return
        const freshText = hit.anchor.dataset.tocTip?.trim()
        if (!freshText) return
        setActive({
          anchor: hit.anchor,
          text: freshText,
          placement: hit.placement,
          source: 'hover'
        })
      }, TOOLTIP_HOVER_OPEN_DELAY_MS)
    }

    const onPointerLeave = () => {
      suppressedAnchor = null
      cancelPending()
      if (activeRef.current?.source === 'hover') setActive(null)
    }

    const onPointerDown = (event: PointerEvent) => {
      const hit = resolveDelegatedTip(event.target, root)
      suppressedAnchor = hit?.anchor ?? null
      cancelPending()
      if (activeRef.current) setActive(null)
    }

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      let isFocusVisible = false
      try {
        isFocusVisible = target.matches(':focus-visible')
      } catch {
        isFocusVisible = false
      }
      if (!isFocusVisible) return
      const hit = resolveDelegatedTip(target, root)
      if (!hit) {
        if (activeRef.current?.source === 'focus') setActive(null)
        return
      }
      cancelPending()
      setActive({
        anchor: hit.anchor,
        text: hit.text,
        placement: hit.placement,
        source: 'focus',
        describedEl: target
      })
    }

    const onFocusOut = () => {
      if (activeRef.current?.source === 'focus') setActive(null)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      cancelPending()
      if (activeRef.current) setActive(null)
    }

    // Dismiss on TOC scroll so a tooltip never ghosts over the sticky `TocHeader`.
    const onScroll = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node) || (!target.contains(root) && !root.contains(target))) return
      cancelPending()
      if (activeRef.current) setActive(null)
    }

    root.addEventListener('pointerover', onPointerOver)
    root.addEventListener('pointerleave', onPointerLeave)
    root.addEventListener('pointerdown', onPointerDown)
    root.addEventListener('focusin', onFocusIn)
    root.addEventListener('focusout', onFocusOut)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })

    return () => {
      cancelPending()
      root.removeEventListener('pointerover', onPointerOver)
      root.removeEventListener('pointerleave', onPointerLeave)
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('focusin', onFocusIn)
      root.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [containerRef, disabled])

  if (!isMounted || !active || !active.anchor.isConnected) return null

  const side = finalPlacement.split('-')[0] as 'top' | 'right' | 'bottom' | 'left'
  const staticSide = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' }[side]
  const arrowStyle: React.CSSProperties = {
    left: middlewareData.arrow?.x != null ? `${middlewareData.arrow.x}px` : '',
    top: middlewareData.arrow?.y != null ? `${middlewareData.arrow.y}px` : '',
    [staticSide]: '-2px'
  }
  const arrowRotation = {
    top: 'rotate-[225deg]',
    right: 'rotate-[315deg]',
    bottom: 'rotate-45',
    left: 'rotate-[135deg]'
  }[side]

  return (
    <FloatingPortal>
      <div
        ref={refs.setFloating}
        id={tooltipId}
        role="tooltip"
        style={{ ...floatingStyles, ...transitionStyles }}
        className="bg-neutral text-neutral-content rounded-field pointer-events-none z-50 max-w-[250px] px-2 py-1 text-xs shadow-[var(--shadow-tooltip)]">
        {active.text}
        <div
          ref={arrowRef}
          style={arrowStyle}
          className={`bg-neutral absolute h-2 w-2 ${arrowRotation}`}
        />
      </div>
    </FloatingPortal>
  )
}
