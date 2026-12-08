import { BookmarkPanelSkeleton } from '@components/bookmarkPanel/components/BookmarkPanelSkeleton'
import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useChatStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useState } from 'react'

import { useHeadingBreadcrumbPath } from '../../hooks/useHeadingBreadcrumbPath'
import { Breadcrumb } from './components/Breadcrumb'
import { HeaderStatusMeta } from './components/HeaderStatusMeta'
import { LayoutSwitcher } from './components/LayoutSwitcher'
import { MoreActionsMenu } from './components/MoreActionsMenu'
import {
  NotificationLevelPanel,
  NotificationMenuRow,
  NotificationToggle
} from './components/NotificationToggle'
import { ShareButton } from './components/ShareButton'
import { useRovingToolbar } from './hooks/useRovingToolbar'

const BookmarkPanel = dynamic(
  () => import('@components/bookmarkPanel').then((m) => m.BookmarkPanel),
  { loading: (p) => <ChunkLoadFallback {...p} skeleton={<BookmarkPanelSkeleton />} /> }
)

const NARROW_COARSE_DOCK_MAX_PX = 400

type OverflowPopoverKind = 'bookmarks' | 'notifications'

function useCoarsePointer(): boolean {
  const [isCoarse, setIsCoarse] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(pointer: coarse)')
    const sync = () => setIsCoarse(mql.matches)
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])

  return isCoarse
}

/**
 * Single width source of truth for folding the notification bell into `⋮` on narrow
 * coarse docks (both Right Dock — including mid-drag — and narrow Bottom Dock).
 * Only commits state when crossing the 400px threshold so panel drags stay 0-re-render.
 */
function useIsNarrowToolbar(el: HTMLElement | null, enabled: boolean): boolean | null {
  const [isNarrow, setIsNarrow] = useState<boolean | null>(null)

  useEffect(() => {
    if (!enabled || !el) {
      setIsNarrow(null)
      return
    }

    const sync = (width: number) => {
      if (width <= 0) return
      setIsNarrow(width <= NARROW_COARSE_DOCK_MAX_PX)
    }

    sync(el.offsetWidth)
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const width =
        entry.borderBoxSize?.[0]?.inlineSize || entry.contentRect?.width || el.offsetWidth
      sync(width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [el, enabled])

  return enabled ? isNarrow : false
}

type Props = {
  children?: React.ReactNode
  className?: string
  /** Controlled channel-details toggle state (wired by #907). */
  detailsOpen?: boolean
  onToggleDetails?: () => void
}

type DesktopToolbarContentProps = {
  toolbarEl: HTMLElement | null
  detailsOpen?: boolean
  onToggleDetails?: () => void
}

const DesktopToolbarContent = ({
  toolbarEl,
  detailsOpen,
  onToggleDetails
}: DesktopToolbarContentProps) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const effectiveChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const storeInspectorOpen = useDesktopPadGeometry((g) => g.inspectorOpen)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const workspaceId = useStore(selectDocumentId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const isCoarsePointer = useCoarsePointer()
  const headingPath = useHeadingBreadcrumbPath()

  const [overflowPopover, setOverflowPopover] = useState<{
    open: boolean
    kind: OverflowPopoverKind
  }>({ open: false, kind: 'bookmarks' })

  const closeOverflowPopover = useCallback(() => {
    setOverflowPopover((prev) => (prev.open ? { ...prev, open: false } : prev))
  }, [])

  const isFull = effectiveLayout === 'full'
  const measuredNarrowToolbar = useIsNarrowToolbar(toolbarEl, !isFull && isCoarsePointer)
  const isNarrowCoarseDock =
    !isFull &&
    isCoarsePointer &&
    (measuredNarrowToolbar ??
      (effectiveLayout === 'right' &&
        effectiveChatWidth > 0 &&
        effectiveChatWidth <= NARROW_COARSE_DOCK_MAX_PX))
  const isFoldedNotif = isSignedIn && isNarrowCoarseDock

  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const canJumpToSection = Boolean(
    headingId && !isWorkspaceChat && headingPath !== null && headingPath.length > 0
  )

  useEffect(() => {
    if (!isFoldedNotif && overflowPopover.open && overflowPopover.kind === 'notifications') {
      closeOverflowPopover()
    }
  }, [isFoldedNotif, overflowPopover.open, overflowPopover.kind, closeOverflowPopover])

  const defaultToggleDetails = useCallback(() => {
    desktopPadGeometryActions.toggleInspector()
  }, [])
  const effectiveOnToggleDetails = onToggleDetails ?? (isFull ? defaultToggleDetails : undefined)
  const isDetailsOpen = detailsOpen ?? (isFull ? storeInspectorOpen : false)
  const hasDetailsToggle = Boolean(effectiveOnToggleDetails)
  const rovingSyncKey = `${effectiveLayout}:${isSignedIn}:${isFoldedNotif}:${hasDetailsToggle}`
  const { toolbarRef, onKeyDown, onFocusCapture } = useRovingToolbar(rovingSyncKey)

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0 overflow-hidden">
        <Breadcrumb headingPath={headingPath} isCoarsePointer={isCoarsePointer} />
        <HeaderStatusMeta headingPath={headingPath} />
      </div>

      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Channel controls"
        onKeyDown={onKeyDown}
        onFocusCapture={onFocusCapture}
        className="flex shrink-0 items-center gap-1.5">
        <div
          role="group"
          aria-label="Channel actions"
          className="bg-base-200 rounded-field [[data-theme='docsplus-dark-hc']_&]:border-base-300 flex shrink-0 items-center [[data-theme='docsplus-dark-hc']_&]:border">
          {isFull && (
            <span data-full-chat-only="true" className="inline-flex">
              <ShareButton
                copyOnly
                className="rounded-field size-8 min-h-8 min-w-8 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
              />
            </span>
          )}
          {!isFoldedNotif && (
            <NotificationToggle className="rounded-field size-8 min-h-8 min-w-8 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9" />
          )}
          {isFull && effectiveOnToggleDetails && (
            <Button
              variant="ghost"
              shape="square"
              size="sm"
              startIcon={Icons.panelRight}
              iconSize={16}
              aria-pressed={isDetailsOpen}
              aria-controls="pad-chat-details"
              aria-label="Toggle channel details"
              tooltip={isDetailsOpen ? 'Hide channel details' : 'Show channel details'}
              data-testid="chat-details-toggle"
              data-chat-details-toggle="true"
              data-full-chat-only="true"
              onClick={effectiveOnToggleDetails}
              className={twMerge(
                'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary rounded-field size-8 min-h-8 min-w-8 p-0 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]',
                isDetailsOpen &&
                  'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)] hover:text-[var(--primary-ink)]'
              )}
            />
          )}
          <div className="relative inline-flex">
            <MoreActionsMenu
              isDetailsOpen={isDetailsOpen}
              onToggleDetails={effectiveOnToggleDetails}
              canJumpToSection={canJumpToSection}
              suppressTooltip={overflowPopover.open}
              onOpenBookmarks={
                isSignedIn ? () => setOverflowPopover({ open: true, kind: 'bookmarks' }) : undefined
              }
              foldedNotificationRow={
                isFoldedNotif ? (
                  <NotificationMenuRow
                    onSelect={() => setOverflowPopover({ open: true, kind: 'notifications' })}
                  />
                ) : undefined
              }
            />
            {isSignedIn && (
              <Popover
                placement="bottom-end"
                open={overflowPopover.open}
                onOpenChange={(open) => {
                  if (!open) closeOverflowPopover()
                }}>
                <PopoverTrigger asChild>
                  <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
                </PopoverTrigger>
                <PopoverContent
                  aria-label={
                    overflowPopover.kind === 'notifications'
                      ? 'Heading chat notification level'
                      : undefined
                  }
                  className={twMerge(
                    popoverPanelClassName,
                    overflowPopover.kind === 'notifications' &&
                      'w-72 max-w-[calc(100vw-1rem)] p-1.5'
                  )}>
                  {overflowPopover.kind === 'bookmarks' ? (
                    <BookmarkPanel />
                  ) : (
                    <NotificationLevelPanel onDone={closeOverflowPopover} />
                  )}
                </PopoverContent>
              </Popover>
            )}
          </div>
        </div>

        <LayoutSwitcher />
      </div>
    </>
  )
}

const ChatroomToolbar = ({ children, className, detailsOpen, onToggleDetails }: Props) => {
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null)

  return (
    <div
      ref={children ? undefined : setToolbarEl}
      className={twMerge(
        'bg-base-100 border-base-300 relative z-40 flex h-12 w-full shrink-0 items-center justify-between gap-2.5 border-b-[length:var(--border,1px)] border-solid pr-3 pl-4 group-data-[chat-layout=full]/chat:pr-4 group-data-[chat-layout=full]/chat:pl-6 pointer-coarse:h-[52px]',
        className
      )}>
      {children ?? (
        <DesktopToolbarContent
          toolbarEl={toolbarEl}
          detailsOpen={detailsOpen}
          onToggleDetails={onToggleDetails}
        />
      )}
    </div>
  )
}

export default ChatroomToolbar
