import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  type Placement,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useMergeRefs,
  useRole
} from '@floating-ui/react'
import { cloneElement, isValidElement, type ReactElement, type ReactNode, useState } from 'react'

const canHover = typeof window !== 'undefined' ? window.matchMedia('(hover: hover)').matches : true

interface TooltipProps {
  title: ReactNode
  children: ReactNode
  placement?: Placement
  showDelay?: number
  className?: string
}

export function Tooltip({
  title,
  children,
  placement = 'top',
  showDelay = 180,
  className = ''
}: TooltipProps) {
  const [open, setOpen] = useState(false)

  const { refs, floatingStyles, context } = useFloating({
    placement,
    strategy: 'fixed',
    open,
    onOpenChange: setOpen,
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
  })

  const hover = useHover(context, {
    enabled: canHover,
    delay: { open: showDelay, close: 0 },
    move: false
  })
  const focus = useFocus(context)
  const dismiss = useDismiss(context, { referencePress: true })
  const role = useRole(context, { role: 'tooltip' })
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role])

  const childRef = isValidElement(children)
    ? ((children as ReactElement<{ ref?: React.Ref<unknown> }>).props?.ref ?? null)
    : null
  const mergedRef = useMergeRefs([refs.setReference, childRef])

  if (!canHover || !title) return <>{children}</>

  const { ref: _childRef, ...childPropsWithoutRef } = isValidElement(children)
    ? ((children as ReactElement<Record<string, unknown>>).props ?? {})
    : ({} as Record<string, unknown>)

  const trigger = isValidElement(children)
    ? cloneElement(
        children as ReactElement<Record<string, unknown>>,
        getReferenceProps({
          ...childPropsWithoutRef,
          ref: mergedRef
        })
      )
    : children

  return (
    <>
      {trigger}
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={floatingStyles}
            className={`bg-neutral text-neutral-content rounded-field pointer-events-none z-50 max-w-64 px-2 py-1 text-xs shadow-[var(--shadow-tooltip)] ${className}`}
            {...getFloatingProps()}>
            {title}
          </div>
        </FloatingPortal>
      )}
    </>
  )
}
