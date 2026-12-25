import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { useMessageCardContext } from '@components/chatroom/components/MessageCard/MessageCardContext'
import Button from '@components/ui/Button'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Tooltip } from '@components/ui/Tooltip'
import { useOverlayTransition } from '@components/ui/useOverlayTransition'
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  type OffsetOptions,
  type Placement,
  safePolygon,
  shift,
  useDismiss,
  useFloating,
  useHover,
  useInteractions,
  useMergeRefs
} from '@floating-ui/react'
import { useRovingToolbar } from '@hooks/useRovingToolbar'
import { usePadOverlay } from '@services/overlayRegistry'
import { twMerge } from '@utils/twMerge'
import debounce from 'lodash/debounce'
import {
  createContext,
  type CSSProperties,
  type FC,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'

class HoverMenuManager {
  private currentOpenMenu: string | null = null
  private menus = new Map<string, () => void>()

  register(id: string, closeCallback: () => void) {
    this.menus.set(id, closeCallback)
  }

  unregister(id: string) {
    this.menus.delete(id)
    if (this.currentOpenMenu === id) {
      this.currentOpenMenu = null
    }
  }

  open(id: string) {
    if (this.currentOpenMenu && this.currentOpenMenu !== id) {
      this.menus.get(this.currentOpenMenu)?.()
    }
    this.currentOpenMenu = id
  }

  close(id: string) {
    if (this.currentOpenMenu === id) {
      this.currentOpenMenu = null
    }
  }
}

const hoverMenuManager = new HoverMenuManager()

const MESSAGE_HOVER_OFFSET: OffsetOptions = { mainAxis: -16, crossAxis: -12 }

interface HoverMenuContextType {
  open: boolean
  setOpen: (open: boolean) => void
  refs: ReturnType<typeof useFloating>['refs']
  floatingStyles: CSSProperties
  context: ReturnType<typeof useFloating>['context']
  getReferenceProps: ReturnType<typeof useInteractions>['getReferenceProps']
  getFloatingProps: ReturnType<typeof useInteractions>['getFloatingProps']
  incrementDropdownCount: () => void
  decrementDropdownCount: () => void
}

const HoverMenuContext = createContext<HoverMenuContextType | null>(null)

export const useOptionalHoverMenuContext = () => useContext(HoverMenuContext)

const useHoverMenuContext = () => {
  const context = useContext(HoverMenuContext)
  if (!context) {
    throw new Error('HoverMenu components must be wrapped in <MessageHoverMenu />')
  }
  return context
}

export interface MessageHoverMenuProps {
  children: ReactNode
  menu: ReactNode
  className?: string
  menuClassName?: string
  ariaLabel?: string
  placement?: Placement
  offset?: OffsetOptions
  delay?: number | { open?: number; close?: number }
  disabled?: boolean
}

const HoverMenuToolbar: FC<{
  children: ReactNode
  menuClassName?: string
  ariaLabel: string
  transitionStyles: CSSProperties
}> = ({ children, menuClassName, ariaLabel, transitionStyles }) => {
  const context = useHoverMenuContext()
  const { toolbarRef, onKeyDown, onFocusCapture } = useRovingToolbar()
  const mergedRef = useMergeRefs([context.refs.setFloating, toolbarRef])
  const floatingProps = context.getFloatingProps({
    onKeyDown,
    onFocusCapture
  })

  return (
    <div
      ref={mergedRef}
      role="toolbar"
      aria-label={ariaLabel}
      style={{
        ...context.floatingStyles,
        ...transitionStyles,
        position: 'fixed',
        maxWidth: '100%'
      }}
      {...floatingProps}
      className={twMerge(
        'border-base-300 bg-base-100 rounded-box z-50 flex flex-row items-center gap-0.5 border p-1 shadow-xl',
        menuClassName
      )}>
      {children}
    </div>
  )
}

const HoverMenuContent: FC<{
  children: ReactNode
  portalRoot?: HTMLElement | React.RefObject<HTMLElement | null> | null
  menuClassName?: string
  ariaLabel: string
}> = ({ children, portalRoot, menuClassName, ariaLabel }) => {
  const context = useHoverMenuContext()
  const { isMounted, styles: transitionStyles } = useOverlayTransition(context.context)

  if (!isMounted) return null

  return (
    <FloatingPortal root={portalRoot ?? undefined}>
      <HoverMenuToolbar
        menuClassName={menuClassName}
        ariaLabel={ariaLabel}
        transitionStyles={transitionStyles}>
        {children}
      </HoverMenuToolbar>
    </FloatingPortal>
  )
}

/**
 * Desktop Virtuoso message hover bar, portaled per chatroom window at `z-30`
 * (below JumpToPresent `z-40`) and bounded to `.message-feed`.
 */
export const MessageHoverMenu = ({
  children,
  menu,
  className,
  menuClassName = 'z-30',
  ariaLabel = 'Message actions',
  placement = 'top-end',
  offset: offsetValue = MESSAGE_HOVER_OFFSET,
  delay = { open: 100, close: 150 },
  disabled = false
}: MessageHoverMenuProps) => {
  const ctx = useOptionalChatroomContext()
  const { cardRef } = useMessageCardContext()
  const feedRef = ctx?.feedRef
  const hoverPortalRef = ctx?.hoverPortalRef

  const [open, setOpen] = useState(false)
  const [openDropdownCount, setOpenDropdownCount] = useState(0)
  const [scrollLocked, setScrollLocked] = useState(false)
  const [isInViewport, setIsInViewport] = useState(true)
  const menuId = useId()

  const getFeed = useCallback((): Element | null => {
    if (feedRef?.current) return feedRef.current
    return cardRef.current?.closest('.message-feed') ?? null
  }, [cardRef, feedRef])

  const incrementDropdownCount = useCallback(() => {
    setOpenDropdownCount((prev) => prev + 1)
  }, [])

  const decrementDropdownCount = useCallback(() => {
    setOpenDropdownCount((prev) => Math.max(0, prev - 1))
  }, [])

  useEffect(() => {
    hoverMenuManager.register(menuId, () => setOpen(false))
    return () => hoverMenuManager.unregister(menuId)
  }, [menuId])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const feed = getFeed()
    const targets: Array<Element | Window | Document> = feed ? [feed] : [window, document]

    const releaseScrollLock = debounce(() => {
      setScrollLocked(false)
    }, 150)

    const handleScroll = () => {
      setScrollLocked(true)
      hoverMenuManager.close(menuId)
      setOpen(false)
      releaseScrollLock()
    }

    targets.forEach((target) => target.addEventListener('scroll', handleScroll, { passive: true }))
    return () => {
      releaseScrollLock.cancel()
      targets.forEach((target) => target.removeEventListener('scroll', handleScroll))
    }
  }, [getFeed, menuId])

  const resolvedBoundary = getFeed()

  const data = useFloating({
    placement,
    open: open && !disabled && !scrollLocked && isInViewport,
    onOpenChange: (newOpen) => {
      if (newOpen && !isInViewport) return
      if (!newOpen && openDropdownCount > 0) return

      if (newOpen) hoverMenuManager.open(menuId)
      else hoverMenuManager.close(menuId)
      setOpen(newOpen)
    },
    whileElementsMounted: autoUpdate,
    // Position with left/top so overlay transitions can animate scale.
    transform: false,
    middleware: [
      offset(offsetValue),
      flip({
        crossAxis: false,
        fallbackAxisSideDirection: 'end',
        padding: 10,
        ...(resolvedBoundary && { boundary: resolvedBoundary })
      }),
      shift({
        padding: 10,
        ...(resolvedBoundary && { boundary: resolvedBoundary })
      })
    ]
  })

  const context = data.context

  const hover = useHover(context, {
    // Move recovery re-enables hover when a card mounts under a still pointer.
    move: true,
    enabled: !disabled && !scrollLocked && isInViewport,
    delay,
    handleClose: safePolygon({ buffer: 8 })
  })
  const dismiss = useDismiss(context, {
    escapeKey: openDropdownCount === 0
  })

  const interactions = useInteractions([hover, dismiss])

  const openRef = useRef(open)
  openRef.current = open

  // IntersectionObserver catches initial mount and layout shifts inside Virtuoso.
  useEffect(() => {
    const scrollContainer = getFeed()
    const referenceEl = data.refs.reference.current
    if (
      !scrollContainer ||
      !(referenceEl instanceof Element) ||
      typeof IntersectionObserver === 'undefined'
    ) {
      setIsInViewport(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        const isVisible = entry.intersectionRatio >= 0.5
        setIsInViewport(isVisible)
        if (!isVisible && openRef.current) setOpen(false)
      },
      { root: scrollContainer, threshold: [0, 0.5, 1] }
    )
    observer.observe(referenceEl)
    return () => observer.disconnect()
  }, [getFeed, data.refs.reference])

  const effectiveOpen = open && !disabled && !scrollLocked && isInViewport
  const menuHighlightState: 'context' | 'hover' | null =
    openDropdownCount > 0 ? 'context' : effectiveOpen ? 'hover' : null

  // Stamp card DOM directly so hover/menu states never re-render MessageCardContext.
  useEffect(() => {
    const card = cardRef.current
    if (!card || !menuHighlightState) return
    card.dataset.menuOpen = menuHighlightState
    return () => {
      if (card.dataset.menuOpen === menuHighlightState) {
        delete card.dataset.menuOpen
      }
    }
  }, [cardRef, menuHighlightState])

  usePadOverlay(effectiveOpen, {
    layer: 'menu',
    dismissOnLayoutSwitch: true,
    dismiss: () => {
      hoverMenuManager.close(menuId)
      setOpen(false)
    }
  })

  const value = useMemo<HoverMenuContextType>(
    () => ({
      open: effectiveOpen,
      setOpen,
      incrementDropdownCount,
      decrementDropdownCount,
      ...interactions,
      ...data
    }),
    [effectiveOpen, incrementDropdownCount, decrementDropdownCount, interactions, data]
  )

  return (
    <HoverMenuContext.Provider value={value}>
      <div
        ref={value.refs.setReference}
        {...value.getReferenceProps()}
        className={twMerge('inline-block', className)}>
        {children}
        <HoverMenuContent
          portalRoot={hoverPortalRef}
          menuClassName={menuClassName}
          ariaLabel={ariaLabel}>
          {menu}
        </HoverMenuContent>
      </div>
    </HoverMenuContext.Provider>
  )
}

export interface HoverMenuDropdownProps {
  children: ReactNode
  trigger: ReactNode
  tooltip: string
}

export const HoverMenuDropdown: FC<HoverMenuDropdownProps> = ({ children, trigger, tooltip }) => {
  const [open, setOpen] = useState(false)
  const hoverMenu = useOptionalHoverMenuContext()
  const incrementDropdownCount = hoverMenu?.incrementDropdownCount
  const decrementDropdownCount = hoverMenu?.decrementDropdownCount

  useEffect(() => {
    if (open && incrementDropdownCount && decrementDropdownCount) {
      incrementDropdownCount()
      return () => decrementDropdownCount()
    }
  }, [open, incrementDropdownCount, decrementDropdownCount])

  return (
    <DropdownMenu
      className="z-[60] max-h-[min(20rem,var(--menu-room))]"
      offset={{ mainAxis: 10, crossAxis: 5 }}
      onOpenChange={setOpen}
      trigger={({ ref, getProps }) => (
        <Tooltip title={tooltip} placement="top" open={open ? false : undefined}>
          <Button
            ref={ref}
            {...getProps({
              'aria-label': tooltip,
              'aria-expanded': open,
              'aria-haspopup': 'menu'
            })}
            variant="ghost"
            size="xs"
            shape="square"
            className={twMerge(
              'rounded-field text-base-content/70 hover:text-base-content disabled:text-base-content/40 focus-visible:ring-primary size-7 min-h-7 min-w-7 border-0 p-0 duration-100 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-8 pointer-coarse:min-h-8 pointer-coarse:min-w-8 [&_svg]:stroke-[1.75]',
              open &&
                'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)] hover:text-[var(--primary-ink)]'
            )}>
            {trigger}
          </Button>
        </Tooltip>
      )}>
      {children}
    </DropdownMenu>
  )
}
