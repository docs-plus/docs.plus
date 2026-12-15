import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingNode,
  FloatingPortal,
  offset,
  Placement,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useFloatingNodeId,
  useInteractions,
  useMergeRefs,
  useRole
} from '@floating-ui/react'
import { usePadOverlay } from '@services/overlayRegistry'
import * as React from 'react'

import { useOverlayTransition } from './useOverlayTransition'

interface PopoverOptions {
  initialOpen?: boolean
  placement?: Placement
  modal?: boolean
  open?: boolean
  offset?: number
  onOpenChange?: (open: boolean) => void
}

export function usePopover({
  initialOpen = false,
  placement = 'bottom',
  modal,
  open: controlledOpen,
  onOpenChange: setControlledOpen,
  offset: offsetSize = 5
}: PopoverOptions = {}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(initialOpen)
  const [labelId, setLabelId] = React.useState<string | undefined>()
  const [descriptionId, setDescriptionId] = React.useState<string | undefined>()

  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = setControlledOpen ?? setUncontrolledOpen
  const nodeId = useFloatingNodeId()

  const data = useFloating({
    nodeId,
    placement,
    open,
    onOpenChange: setOpen,
    whileElementsMounted: autoUpdate,
    // left/top positioning — the overlay transition animates `transform: scale()`.
    transform: false,
    middleware: [
      offset(offsetSize),
      // No side fallback: a side placement let shift() lift a tall panel over its own trigger.
      flip({
        crossAxis: placement.includes('-'),
        padding: offsetSize
      }),
      shift({ padding: offsetSize }),
      size({
        padding: offsetSize,
        apply({ availableHeight, elements }) {
          // Cap only a panel taller than the space, so small popovers keep their own box.
          // Measure uncapped: a `max-h-[inherit]` child reports the cap as its own height.
          elements.floating.style.maxHeight = ''
          const tooTall = elements.floating.scrollHeight > availableHeight
          Object.assign(elements.floating.style, {
            maxHeight: tooTall ? `${Math.max(0, Math.floor(availableHeight))}px` : '',
            overflowY: tooTall ? 'auto' : ''
          })
        }
      })
    ]
  })

  const context = data.context

  const click = useClick(context, {
    enabled: controlledOpen == null
  })
  const dismiss = useDismiss(context)
  const role = useRole(context)

  const interactions = useInteractions([click, dismiss, role])

  usePadOverlay(open, {
    layer: 'popover',
    dismissOnLayoutSwitch: true,
    dismiss: () => setOpen(false)
  })

  return React.useMemo(
    () => ({
      open,
      setOpen,
      nodeId,
      ...interactions,
      ...data,
      modal,
      labelId,
      descriptionId,
      setLabelId,
      setDescriptionId
    }),
    [open, setOpen, nodeId, interactions, data, modal, labelId, descriptionId]
  )
}

type ContextType = ReturnType<typeof usePopover> | null

const PopoverContext = React.createContext<ContextType>(null)

/**
 * Elements a host keeps INSIDE the focus trap, so `FloatingFocusManager.markOthers()`
 * doesn't stamp `data-floating-ui-inert` on them. The pad editor region supplies its
 * ProseMirror root. That inert storm would otherwise make ProseMirror's DOMObserver
 * reconcile a wide range and recreate media node views (the embeds reload).
 */
const PopoverInsideElementsContext = React.createContext<(() => Element[]) | null>(null)
export const PopoverInsideElementsProvider = PopoverInsideElementsContext.Provider

export const usePopoverContext = () => {
  const context = React.useContext(PopoverContext)

  if (context == null) {
    throw new Error('Popover components must be wrapped in <Popover />')
  }

  return context
}

export const usePopoverState = (): {
  isOpen: boolean
  setOpen: (open: boolean) => void
  close: () => void
} => {
  const context = React.useContext(PopoverContext)

  if (context == null) {
    return {
      isOpen: false,
      setOpen: () => {},
      close: () => {}
    }
  }

  return {
    isOpen: context.open,
    setOpen: context.setOpen,
    close: () => context.setOpen(false)
  }
}

export function usePopoverLabel(id: string | undefined): void {
  const context = React.useContext(PopoverContext)
  const setLabelId = context?.setLabelId

  React.useLayoutEffect(() => {
    if (!setLabelId || !id) return
    setLabelId(id)
    return () => setLabelId((current) => (current === id ? undefined : current))
  }, [id, setLabelId])
}

export function Popover({
  children,
  modal = false,
  ...restOptions
}: {
  children: React.ReactNode
} & PopoverOptions) {
  const popover = usePopover({ modal, ...restOptions })
  return (
    <FloatingNode id={popover.nodeId}>
      <PopoverContext.Provider value={popover}>{children}</PopoverContext.Provider>
    </FloatingNode>
  )
}

interface PopoverTriggerProps {
  children: React.ReactNode
  asChild?: boolean
}

type ElementWithOptionalRef = React.ReactElement<{ ref?: React.Ref<HTMLElement> }> & {
  ref?: React.Ref<HTMLElement>
}

// React 19: ref is a regular prop — read from both locations for cross-version safety.
function getElementRef(node: React.ReactNode): React.Ref<HTMLElement> | null {
  if (!React.isValidElement(node)) return null
  const el = node as ElementWithOptionalRef
  return el.props?.ref ?? el.ref ?? null
}

export const PopoverTrigger = React.forwardRef<
  HTMLElement,
  React.HTMLProps<HTMLElement> & PopoverTriggerProps
>(function PopoverTrigger({ children, asChild = false, ...props }, propRef) {
  const context = usePopoverContext()
  const childrenRef = getElementRef(children)
  const ref = useMergeRefs<HTMLElement>([context.refs.setReference, propRef, childrenRef])

  if (asChild && React.isValidElement<Record<string, unknown>>(children)) {
    const { ref: _childRef, ...childPropsWithoutRef } = children.props ?? {}
    return React.cloneElement(children, {
      ...context.getReferenceProps({
        ...props,
        ...childPropsWithoutRef
      }),
      'data-state': context.open ? 'open' : 'closed',
      ref
    })
  }

  return (
    <button
      ref={ref}
      type="button"
      data-state={context.open ? 'open' : 'closed'}
      {...context.getReferenceProps(props)}>
      {children}
    </button>
  )
})

/**
 * Shared Tier 1 surface for full anchored popover panels (#623, ruling 2026-12-15).
 * Keep in lockstep with `contextMenuPanelClassName` and Dialog.tsx's `modalPanelFrameClassName` —
 * one Tier 1 floating-panel language (`rounded-floating`, `--floating-border`, `--shadow-floating`).
 */
export const popoverPanelClassName =
  'rounded-floating bg-base-100 z-50 w-[28rem] overflow-hidden p-0 [border:var(--floating-border)] shadow-[var(--shadow-floating)]'

export const PopoverContent = React.forwardRef<HTMLDivElement, React.HTMLProps<HTMLDivElement>>(
  function PopoverContent({ style, ...props }, propRef) {
    const { context: floatingContext, ...context } = usePopoverContext()
    const ref = useMergeRefs<HTMLDivElement>([context.refs.setFloating, propRef])
    const { isMounted, styles: transitionStyles } = useOverlayTransition(floatingContext)
    const getInsideElements = React.useContext(PopoverInsideElementsContext)

    if (!isMounted) return null

    return (
      <FloatingPortal>
        <FloatingFocusManager
          context={floatingContext}
          modal={context.modal}
          getInsideElements={getInsideElements ?? undefined}>
          <div
            ref={ref}
            style={{ ...context.floatingStyles, ...transitionStyles, ...style }}
            aria-labelledby={context.labelId}
            aria-describedby={context.descriptionId}
            {...context.getFloatingProps(props)}>
            {props.children}
          </div>
        </FloatingFocusManager>
      </FloatingPortal>
    )
  }
)

export const PopoverClose = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(function PopoverClose(props, ref) {
  const { setOpen } = usePopoverContext()
  return (
    <button
      type="button"
      ref={ref}
      {...props}
      onClick={(event) => {
        props.onClick?.(event)
        setOpen(false)
      }}
    />
  )
})
