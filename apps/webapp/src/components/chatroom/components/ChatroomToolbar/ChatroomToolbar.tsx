import Button from '@components/ui/Button'
import { useCoarsePointer } from '@hooks/useCoarsePointer'
import { useRovingToolbar } from '@hooks/useRovingToolbar'
import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import {
  selectDockedHeadingId,
  selectDocumentId,
  selectIsSignedIn,
  useAuthStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { twMerge } from '@utils/twMerge'
import { useEffect, useState } from 'react'

import { useHeadingBreadcrumbPath } from '../../hooks/useHeadingBreadcrumbPath'
import { Breadcrumb } from './components/Breadcrumb'
import { LayoutSwitcher } from './components/LayoutSwitcher'
import { MoreActionsMenu } from './components/MoreActionsMenu'
import { NotificationToggle } from './components/NotificationToggle'
import { ShareButton } from './components/ShareButton'

const NARROW_COARSE_DOCK_MAX_PX = 400

/**
 * Width gate for folding notifications into `⋮` on narrow coarse docks.
 * Commits state only when crossing 400px so panel drags stay zero-re-render.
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
}

const DesktopToolbarContent = ({ toolbarEl }: { toolbarEl: HTMLElement | null }) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const effectiveChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const storeInspectorOpen = useDesktopPadGeometry((g) => g.inspectorOpen)
  const headingId = useChatWindowsStore(selectDockedHeadingId)
  const workspaceId = useStore(selectDocumentId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const isCoarsePointer = useCoarsePointer()
  const headingPath = useHeadingBreadcrumbPath()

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

  const isDetailsOpen = isFull && storeInspectorOpen
  const rovingSyncKey = `${effectiveLayout}:${isSignedIn}:${isFoldedNotif}`
  const { toolbarRef, onKeyDown, onFocusCapture } = useRovingToolbar(rovingSyncKey)

  return (
    <>
      <div className="flex min-w-0 flex-1 items-center">
        <Breadcrumb headingPath={headingPath} isCoarsePointer={isCoarsePointer} />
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
          {isFull && (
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
              onClick={() => desktopPadGeometryActions.toggleInspector()}
              className={twMerge(
                'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary rounded-field size-8 min-h-8 min-w-8 p-0 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]',
                isDetailsOpen &&
                  'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)] hover:text-[var(--primary-ink)]'
              )}
            />
          )}
          <MoreActionsMenu canJumpToSection={canJumpToSection} foldNotifications={isFoldedNotif} />
        </div>

        <LayoutSwitcher />
      </div>
    </>
  )
}

const ChatroomToolbar = ({ children, className }: Props) => {
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null)

  return (
    <div
      ref={children ? undefined : setToolbarEl}
      className={twMerge(
        'bg-base-100 border-base-300 relative z-40 flex h-12 w-full shrink-0 items-center justify-between gap-2.5 border-b-[length:var(--border,1px)] border-solid pr-3 pl-4 group-data-[chat-layout=full]/chat:pr-4 group-data-[chat-layout=full]/chat:pl-6 pointer-coarse:h-[52px]',
        className
      )}>
      {children ?? <DesktopToolbarContent toolbarEl={toolbarEl} />}
    </div>
  )
}

export default ChatroomToolbar
