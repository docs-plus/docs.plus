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
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useChatStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import { useCallback, useEffect, useRef, useState } from 'react'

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

type Props = {
  children?: React.ReactNode
  className?: string
  /** Controlled channel-details toggle state (wired by #907; falls back to local toggle shell). */
  detailsOpen?: boolean
  onToggleDetails?: () => void
}

type DesktopToolbarContentProps = {
  detailsOpen?: boolean
  onToggleDetails?: () => void
}

const DesktopToolbarContent = ({
  detailsOpen: controlledDetailsOpen,
  onToggleDetails
}: DesktopToolbarContentProps) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const effectiveChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const workspaceId = useStore(selectDocumentId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const isCoarsePointer = useCoarsePointer()
  const headingPath = useHeadingBreadcrumbPath()

  const [uncontrolledDetailsOpen, setUncontrolledDetailsOpen] = useState(false)
  const [activePopover, setActivePopover] = useState<OverflowPopoverKind | null>(null)
  const lastPopoverRef = useRef<OverflowPopoverKind>('bookmarks')
  if (activePopover) lastPopoverRef.current = activePopover
  const renderedPopover = activePopover ?? lastPopoverRef.current

  const isFull = effectiveLayout === 'full'
  const isNarrowCoarseDock =
    effectiveLayout === 'right' &&
    isCoarsePointer &&
    effectiveChatWidth > 0 &&
    effectiveChatWidth <= 400
  const isFoldedNotif = !isFull && isSignedIn && isNarrowCoarseDock

  const isWorkspaceChat = Boolean(headingId && workspaceId && headingId === workspaceId)
  const canJumpToSection = Boolean(
    headingId && !isWorkspaceChat && headingPath !== null && headingPath.length > 0
  )

  useEffect(() => {
    if (!isFoldedNotif && activePopover === 'notifications') {
      setActivePopover(null)
    }
  }, [isFoldedNotif, activePopover])

  const isDetailsOpen = controlledDetailsOpen ?? uncontrolledDetailsOpen
  const handleToggleDetails = useCallback(() => {
    if (onToggleDetails) {
      onToggleDetails()
      return
    }
    setUncontrolledDetailsOpen((prev) => !prev)
  }, [onToggleDetails])

  const rovingSyncKey = `${effectiveLayout}:${isSignedIn}:${isFoldedNotif}`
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
            <NotificationToggle
              className={twMerge(
                'rounded-field size-8 min-h-8 min-w-8 p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9',
                !isFull && '@max-[400px]/chat:pointer-coarse:hidden'
              )}
            />
          )}
          {isFull && (
            <Button
              variant="ghost"
              shape="square"
              size="sm"
              startIcon={Icons.panelRight}
              iconSize={16}
              aria-pressed={isDetailsOpen}
              aria-controls={onToggleDetails ? 'pad-chat-details' : undefined}
              aria-label="Toggle channel details"
              tooltip={isDetailsOpen ? 'Hide channel details' : 'Show channel details'}
              data-testid="chat-details-toggle"
              data-full-chat-only="true"
              onClick={handleToggleDetails}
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
              onToggleDetails={handleToggleDetails}
              canJumpToSection={canJumpToSection}
              suppressTooltip={activePopover !== null}
              onOpenBookmarks={isSignedIn ? () => setActivePopover('bookmarks') : undefined}
              foldedNotificationRow={
                isFoldedNotif ? (
                  <NotificationMenuRow onSelect={() => setActivePopover('notifications')} />
                ) : undefined
              }
            />
            {isSignedIn && (
              <Popover
                placement="bottom-end"
                open={activePopover !== null}
                onOpenChange={(open) => {
                  if (!open) setActivePopover(null)
                }}>
                <PopoverTrigger asChild>
                  <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
                </PopoverTrigger>
                <PopoverContent
                  className={twMerge(
                    popoverPanelClassName,
                    renderedPopover === 'notifications' && 'w-72 max-w-[calc(100vw-1rem)] p-1.5'
                  )}>
                  {renderedPopover === 'bookmarks' ? (
                    <BookmarkPanel />
                  ) : (
                    <NotificationLevelPanel onDone={() => setActivePopover(null)} />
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
  return (
    <div
      className={twMerge(
        'bg-base-100 border-base-300 relative z-40 flex h-12 w-full shrink-0 items-center justify-between gap-2.5 border-b-[length:var(--border,1px)] border-solid pr-3 pl-4 group-data-[chat-layout=full]/chat:pr-4 group-data-[chat-layout=full]/chat:pl-6 pointer-coarse:h-[52px]',
        className
      )}>
      {children ?? (
        <DesktopToolbarContent detailsOpen={detailsOpen} onToggleDetails={onToggleDetails} />
      )}
    </div>
  )
}

export default ChatroomToolbar
