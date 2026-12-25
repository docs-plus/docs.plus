import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingNode,
  FloatingPortal,
  type FloatingPortalProps,
  FloatingTree,
  offset,
  type OffsetOptions,
  type Placement,
  safePolygon,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useFloatingNodeId,
  useFloatingParentNodeId,
  useFloatingTree,
  useHover,
  type useInteractions,
  useListItem,
  useMergeRefs
} from '@floating-ui/react'
import { Icons } from '@icons'
import { usePadOverlay } from '@services/overlayRegistry'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useCallback, useEffect, useState } from 'react'

import {
  contextMenuPanelClassName,
  ContextMenuRow,
  contextMenuRowHostClassName,
  MenuListProvider,
  useContextMenuContext,
  useMenuList
} from './ContextMenu'
import { useOverlayTransition } from './useOverlayTransition'

// Non-modal, so excluding the editors costs no a11y. It keeps markOthers from stamping
// `data-floating-ui-inert` on a ProseMirror root, which recreates its node views.
const editorRoots = () => Array.from(document.querySelectorAll('.ProseMirror'))

// A menu taller than the room beside its trigger scrolls instead of leaving the window.
const fitHeight = size({
  padding: 8,
  apply({ availableHeight, elements }) {
    // A variable, not `max-height`, so a menu that wants to be shorter can still say so.
    const room = `${Math.max(0, Math.floor(availableHeight))}px`
    elements.floating.style.setProperty('--menu-room', room)
  }
})
const scrollPanelClassName = twMerge(
  contextMenuPanelClassName,
  'max-h-(--menu-room) max-w-full scrollbar-custom scrollbar-thin overflow-y-auto overscroll-contain'
)

export interface DropdownMenuTriggerProps {
  ref: ReturnType<typeof useFloating>['refs']['setReference']
  getProps: ReturnType<typeof useInteractions>['getReferenceProps']
}

export interface DropdownMenuProps {
  /** The trigger needs an `aria-label`: `useRole` names the menu after it. */
  trigger: (props: DropdownMenuTriggerProps) => ReactNode
  /** `MenuItem` rows with `ContextMenuRow` bodies; `ContextMenuDivider` between groups. */
  children: ReactNode
  placement?: Placement
  /** Floating UI offset relative to the trigger (defaults to 4). */
  offset?: OffsetOptions
  /** Merged onto the panel, such as `z-[60]` for a menu stacked on a floating surface. */
  className?: string
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  /**
   * Portal target. A menu inside a modal portals into the modal, so its outside-press
   * dismiss counts the menu as inside.
   */
  portalRoot?: FloatingPortalProps['root']
}

/**
 * Closes the active `DropdownMenu` and any nested `DropdownSubmenu` stack in one call.
 */
export function useDropdownMenuClose() {
  const { setIsOpen } = useContextMenuContext()
  const tree = useFloatingTree()

  return useCallback(() => {
    if (tree) {
      tree.events.emit('click')
    } else {
      setIsOpen(false)
    }
  }, [tree, setIsOpen])
}

function DropdownMenuInner({
  trigger,
  children,
  placement = 'bottom-end',
  offset: offsetValue = 4,
  className,
  onOpenChange,
  disabled = false,
  portalRoot
}: DropdownMenuProps) {
  const [open, setOpenState] = useState(false)

  // One setter for every close path, so the host's onOpenChange never misses a row close.
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next)
      onOpenChange?.(next)
    },
    [onOpenChange]
  )

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open, setOpen])

  usePadOverlay(open, {
    layer: 'menu',
    dismissOnLayoutSwitch: true,
    dismiss: () => setOpen(false)
  })

  const nodeId = useFloatingNodeId()
  const parentId = useFloatingParentNodeId()
  const tree = useFloatingTree()
  const isNested = parentId != null

  useEffect(() => {
    if (!tree) return
    const handleTreeClick = () => setOpen(false)
    tree.events.on('click', handleTreeClick)
    return () => {
      tree.events.off('click', handleTreeClick)
    }
  }, [tree, setOpen])

  const { refs, floatingStyles, context } = useFloating({
    nodeId,
    placement,
    open,
    onOpenChange: setOpen,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    // left/top positioning — the overlay transition animates `transform: scale()`.
    transform: false,
    middleware: [offset(offsetValue), flip({ padding: 8 }), shift({ padding: 8 }), fitHeight]
  })

  const { isMounted, styles: transitionStyles } = useOverlayTransition(context)

  const click = useClick(context, { enabled: !disabled })
  const dismiss = useDismiss(context)
  const { getReferenceProps, getFloatingProps, listProps } = useMenuList(context, setOpen, [
    click,
    dismiss
  ])

  return (
    <FloatingNode id={nodeId}>
      {trigger({ ref: refs.setReference, getProps: getReferenceProps })}
      {isMounted && (
        <FloatingPortal root={portalRoot}>
          <FloatingFocusManager
            context={context}
            modal={false}
            initialFocus={refs.floating}
            getInsideElements={editorRoots}>
            <ul
              ref={refs.setFloating}
              style={{ ...floatingStyles, ...transitionStyles }}
              {...getFloatingProps()}
              className={twMerge(scrollPanelClassName, isNested ? 'z-[60]' : 'z-50', className)}>
              <MenuListProvider {...listProps}>{children}</MenuListProvider>
            </ul>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </FloatingNode>
  )
}

/**
 * The click-opened action menu. Rows close it through `useContextMenuContext().setIsOpen(false)`
 * or `useDropdownMenuClose()`; focus returns to the trigger unless the row moved it.
 */
export function DropdownMenu(props: DropdownMenuProps) {
  const parentId = useFloatingParentNodeId()
  if (parentId === null) {
    return (
      <FloatingTree>
        <DropdownMenuInner {...props} />
      </FloatingTree>
    )
  }
  return <DropdownMenuInner {...props} />
}

export interface DropdownSubmenuProps {
  label: ReactNode
  icon?: ReactNode
  disabled?: boolean
  children: ReactNode
  className?: string
  portalRoot?: FloatingPortalProps['root']
}

/**
 * Nested submenu item inside a `DropdownMenu`. Opens on hover (with pointer corridor),
 * click, or `ArrowRight`/`Enter`/`Space`; closes on `ArrowLeft` or `Escape` without
 * dismissing the parent menu.
 */
export function DropdownSubmenu({
  label,
  icon,
  disabled = false,
  children,
  className,
  portalRoot
}: DropdownSubmenuProps) {
  const [open, setOpen] = useState(false)
  const [openedByKey, setOpenedByKey] = useState(false)
  const parentMenu = useContextMenuContext()
  const { ref: listItemRef, index } = useListItem()

  const nodeId = useFloatingNodeId()
  const parentId = useFloatingParentNodeId()
  const tree = useFloatingTree()

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  useEffect(() => {
    if (!tree) return
    const handleTreeClick = () => setOpen(false)
    tree.events.on('click', handleTreeClick)
    return () => {
      tree.events.off('click', handleTreeClick)
    }
  }, [tree])

  const { refs, floatingStyles, context } = useFloating({
    nodeId,
    placement: 'right-start',
    open,
    // A close keeps `openedByKey`: the focus manager reads it to return focus to this row.
    onOpenChange: (next, _event, reason) => {
      if (next && reason === 'hover') setOpenedByKey(false)
      setOpen(next)
    },
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    transform: false,
    middleware: [
      offset({ mainAxis: 4, alignmentAxis: -6 }),
      flip({ fallbackPlacements: ['left-start'], padding: 8 }),
      shift({ padding: 8 }),
      fitHeight
    ]
  })

  const { isMounted, styles: transitionStyles } = useOverlayTransition(context)

  const hover = useHover(context, {
    enabled: !disabled,
    delay: { open: 75 },
    handleClose: safePolygon({ blockPointerEvents: true })
  })
  const click = useClick(context, { enabled: !disabled, toggle: false })
  const dismiss = useDismiss(context, { bubbles: { escapeKey: false, outsidePress: true } })

  const { getReferenceProps, getFloatingProps, setActiveIndex, listProps } = useMenuList(
    context,
    setOpen,
    [hover, click, dismiss],
    true
  )

  const mergedRef = useMergeRefs([listItemRef, refs.setReference])

  const referenceProps = getReferenceProps(
    parentMenu.getItemProps({
      ref: mergedRef,
      tabIndex: parentMenu.activeIndex === index ? 0 : -1,
      onClick(e: React.MouseEvent<HTMLElement>) {
        e.stopPropagation()
        if (disabled) return
        setOpenedByKey(false)
        setOpen(true)
      },
      onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
        if (disabled) return
        if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          setOpenedByKey(true)
          setActiveIndex(0)
          setOpen(true)
        }
      }
    })
  )

  return (
    <FloatingNode id={nodeId}>
      <li
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        className={twMerge(
          contextMenuRowHostClassName,
          'cursor-pointer',
          disabled && 'cursor-not-allowed'
        )}
        {...referenceProps}>
        <ContextMenuRow
          icon={icon}
          disabled={disabled}
          active={open}
          trailing={<Icons.chevronRight size={14} className="opacity-60" aria-hidden />}>
          {label}
        </ContextMenuRow>
      </li>
      {isMounted && (
        <FloatingPortal root={portalRoot}>
          <FloatingFocusManager
            context={context}
            modal={false}
            initialFocus={openedByKey ? 0 : -1}
            returnFocus={openedByKey}
            getInsideElements={editorRoots}>
            <ul
              ref={refs.setFloating}
              style={{ ...floatingStyles, ...transitionStyles }}
              {...getFloatingProps()}
              className={twMerge(
                scrollPanelClassName,
                parentId != null ? 'z-[60]' : 'z-50',
                className
              )}>
              <MenuListProvider {...listProps}>{children}</MenuListProvider>
            </ul>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </FloatingNode>
  )
}
