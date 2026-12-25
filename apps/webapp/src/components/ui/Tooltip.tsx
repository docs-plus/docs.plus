import {
  arrow,
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  Placement,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useMergeRefs,
  useRole
} from '@floating-ui/react'
import { cloneElement, isValidElement, ReactNode, useRef, useState } from 'react'

import { useOverlayTransition } from './useOverlayTransition'

/** Touch-only devices have no hover — tooltips are irrelevant */
const canHover = typeof window !== 'undefined' ? window.matchMedia('(hover: hover)').matches : true

// A closing menu or dialog also returns focus. Only these keys mean the user moved it.
const FOCUS_MOVE_KEYS = ['Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
let focusMovedByKey = false
if (typeof window !== 'undefined') {
  const onKey = (e: KeyboardEvent) => (focusMovedByKey = FOCUS_MOVE_KEYS.includes(e.key))
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pointerdown', () => (focusMovedByKey = false), true)
}

interface TooltipProps {
  title: ReactNode
  /** Trigger must accept a ref. */
  children: ReactNode
  placement?: Placement
  showDelay?: number
  hideDelay?: number
  className?: string
  /** `false` force-closes; omit for uncontrolled. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function Tooltip({
  title,
  children,
  placement = 'top',
  showDelay = 200,
  hideDelay = 0,
  className = '',
  open: controlledOpen,
  onOpenChange: setControlledOpen
}: TooltipProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const arrowRef = useRef<HTMLDivElement>(null)

  const isOpen = controlledOpen ?? uncontrolledOpen

  const {
    refs,
    floatingStyles,
    context,
    middlewareData,
    placement: finalPlacement
  } = useFloating({
    placement,
    strategy: 'fixed',
    open: isOpen,
    onOpenChange: (open, event, reason) => {
      if (open && reason === 'focus') {
        const target = event?.target as Element | undefined
        // Never over the menu of a trigger that is still expanded.
        if (!focusMovedByKey || target?.matches('[aria-haspopup][aria-expanded="true"]')) return
      }
      setControlledOpen?.(open)
      setUncontrolledOpen(open)
    },
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(8),
      flip({
        crossAxis: placement.includes('-'),
        fallbackAxisSideDirection: 'start',
        padding: 4
      }),
      shift({ padding: 4 }),
      arrow({ element: arrowRef })
    ]
  })

  const hover = useHover(context, {
    enabled: canHover && controlledOpen == null,
    delay: { open: showDelay, close: hideDelay },
    move: false
  })
  const focus = useFocus(context, {
    enabled: canHover && controlledOpen == null,
    visibleOnly: true
  })
  // A key on the trigger closes it, so it never sits over what that key opens or edits.
  const keyClose = { reference: { onKeyDown: () => setUncontrolledOpen(false) } }
  // A press closes it, or it stays up over the next toolbar button. It also cancels a
  // pending show, and hover waits for a fresh pointer enter before it opens again.
  // Esc also reaches the dialog or Find bar below, so a focus tooltip costs no extra press.
  const dismiss = useDismiss(context, {
    referencePress: controlledOpen == null,
    bubbles: { escapeKey: true }
  })
  const role = useRole(context, { role: 'tooltip' })

  const { getReferenceProps, getFloatingProps } = useInteractions([
    hover,
    focus,
    dismiss,
    role,
    keyClose
  ])

  // Tooltip tier: 100ms opacity-only fade-in, instant dismissal, never scale.
  const { isMounted, styles: transitionStyles } = useOverlayTransition(context, {
    scale: false,
    openMs: 100,
    closeMs: 0
  })

  // React 19: ref is a regular prop in element.props — read from both locations
  const childRef = isValidElement(children)
    ? ((children as any).props?.ref ?? (children as any).ref ?? null)
    : null
  const mergedRef = useMergeRefs([refs.setReference, childRef])

  // Touch-only devices — render children without tooltip overhead (after all hooks)
  if (!canHover) return <>{children}</>

  // Strip `ref` from child props so it doesn't overwrite our merged ref (React 19 compat)
  const { ref: _childRef, ...childPropsWithoutRef } = isValidElement(children)
    ? ((children as React.ReactElement<any>).props ?? {})
    : ({} as Record<string, unknown>)

  const trigger = isValidElement(children)
    ? cloneElement(
        children as React.ReactElement<any>,
        getReferenceProps({
          ...childPropsWithoutRef,
          ref: mergedRef // Must come LAST to take precedence
        })
      )
    : children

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
    <>
      {trigger}
      {isMounted && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={{ ...floatingStyles, ...transitionStyles }}
            className={`bg-neutral text-neutral-content rounded-field pointer-events-none z-50 max-w-[250px] px-2 py-1 text-xs shadow-[var(--shadow-tooltip)] ${className}`}
            {...getFloatingProps()}>
            {title}
            <div
              ref={arrowRef}
              style={arrowStyle}
              className={`bg-neutral absolute h-2 w-2 ${arrowRotation}`}
            />
          </div>
        </FloatingPortal>
      )}
    </>
  )
}
