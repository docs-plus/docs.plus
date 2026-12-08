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
import React, { type RefObject, useEffect, useId, useLayoutEffect, useRef } from 'react'

import { isFocusVisible, usePassiveHoverOverlay } from './hooks/usePassiveHoverOverlay'

const TOOLTIP_HOVER_OPEN_DELAY_MS = 200
const ALLOWED_PLACEMENTS: ReadonlySet<string> = new Set(['top', 'right', 'bottom', 'left'])

type DelegatedTipPayload = {
  anchor: HTMLElement
  text: string
  placement: Placement
  describedEl?: HTMLElement
}

function readAnchorTip(anchor: HTMLElement, describedEl?: HTMLElement): DelegatedTipPayload | null {
  if (!anchor.isConnected) return null
  const text = anchor.dataset.tocTip?.trim()
  if (!text) return null
  const rawPlacement = anchor.dataset.tocTipPlacement
  const placement: Placement =
    rawPlacement && ALLOWED_PLACEMENTS.has(rawPlacement) ? (rawPlacement as Placement) : 'right'
  return { anchor, text, placement, describedEl }
}

function resolveDelegatedTip(
  target: EventTarget | null,
  root: HTMLElement,
  describedEl?: HTMLElement
): DelegatedTipPayload | null {
  if (!(target instanceof Element)) return null
  // Let AvatarStack keep its own tooltips without double-layering the changed-row tip.
  if (target.closest('.avatar-group')) return null
  const anchor = target.closest<HTMLElement>('[data-toc-tip]')
  if (!anchor || !root.contains(anchor)) return null
  return readAnchorTip(anchor, describedEl)
}

const isAnchorConnected = (tip: DelegatedTipPayload) => tip.anchor.isConnected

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
  const arrowRef = useRef<HTMLDivElement>(null)
  const tooltipId = useId()

  const { active, isOpen, controller } = usePassiveHoverOverlay<HTMLElement, DelegatedTipPayload>({
    openDelayMs: TOOLTIP_HOVER_OPEN_DELAY_MS,
    closeDelayMs: 0,
    disabled,
    isValid: isAnchorConnected,
    dismissOnScrollRef: containerRef
  })

  const tip = active?.value ?? null

  const {
    refs,
    floatingStyles,
    context,
    middlewareData,
    placement: finalPlacement
  } = useFloating({
    placement: tip?.placement ?? 'right',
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
    refs.setReference(tip?.anchor ?? null)
  }, [tip?.anchor, refs])

  // Attach `aria-describedby` only while keyboard-focused on a control without an existing one.
  useEffect(() => {
    const el = isOpen ? tip?.describedEl : undefined
    if (!el || el.hasAttribute('aria-describedby')) return
    el.setAttribute('aria-describedby', tooltipId)
    return () => {
      if (el.getAttribute('aria-describedby') === tooltipId) {
        el.removeAttribute('aria-describedby')
      }
    }
  }, [tip?.describedEl, isOpen, tooltipId])

  useEffect(() => {
    const root = containerRef.current
    if (!root || disabled) return

    const canHover =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(hover: hover)').matches
        : true

    const onPointerOver = (event: PointerEvent) => {
      if (!canHover) return
      const hit = resolveDelegatedTip(event.target, root)
      if (!hit) {
        controller.hoverAway({ held: false })
        return
      }
      controller.hoverTarget(hit.anchor, () => readAnchorTip(hit.anchor), {
        isSameValue: (current) => current.text === hit.text
      })
    }

    const onPointerLeave = () => {
      controller.hoverAway({ held: false })
    }

    const onPointerDown = (event: PointerEvent) => {
      const hit = resolveDelegatedTip(event.target, root)
      controller.pointerDown(hit?.anchor ?? null)
    }

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement) || !isFocusVisible(target)) return
      const hit = resolveDelegatedTip(target, root, target)
      if (!hit) {
        controller.releaseFocus()
        return
      }
      controller.focusOpen(hit.anchor, hit)
    }

    const onFocusOut = () => {
      controller.releaseFocus()
    }

    root.addEventListener('pointerover', onPointerOver)
    root.addEventListener('pointerleave', onPointerLeave)
    root.addEventListener('pointerdown', onPointerDown)
    root.addEventListener('focusin', onFocusIn)
    root.addEventListener('focusout', onFocusOut)

    return () => {
      root.removeEventListener('pointerover', onPointerOver)
      root.removeEventListener('pointerleave', onPointerLeave)
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('focusin', onFocusIn)
      root.removeEventListener('focusout', onFocusOut)
    }
  }, [containerRef, controller, disabled])

  if (!isMounted || !tip || !tip.anchor.isConnected) return null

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
        {tip.text}
        <div
          ref={arrowRef}
          style={arrowStyle}
          className={`bg-neutral absolute h-2 w-2 ${arrowRotation}`}
        />
      </div>
    </FloatingPortal>
  )
}
