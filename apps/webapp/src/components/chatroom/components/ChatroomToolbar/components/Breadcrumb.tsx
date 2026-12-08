import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useEffect, useMemo, useState } from 'react'

import type { HeadingBreadcrumbItem } from '../../../utils/buildHeadingPath'
import { ChatroomBreadcrumbSkeleton } from '../../skeleton'
import { solveSmartBreadcrumb } from '../utils/solveSmartBreadcrumb'

type Props = {
  className?: string
  headingPath: HeadingBreadcrumbItem[] | null
  isCoarsePointer: boolean
}

type OverflowRowProps = {
  ancestor: HeadingBreadcrumbItem
  depth: number
  onSelect: (ancestor: HeadingBreadcrumbItem) => void
}

const BreadcrumbOverflowRow = ({ ancestor, depth, onSelect }: OverflowRowProps) => {
  const { setIsOpen } = useContextMenuContext()
  const Icon = depth === 0 ? Icons.fileText : Icons.chatroom

  return (
    <MenuItem
      style={{ paddingLeft: `${depth * 10}px` }}
      onClick={() => {
        setIsOpen(false)
        onSelect(ancestor)
      }}>
      <ContextMenuRow icon={<Icon size={15} aria-hidden />} className="py-1.5">
        <span className="block truncate">{ancestor.text}</span>
      </ContextMenuRow>
    </MenuItem>
  )
}

export const Breadcrumb = ({ className, headingPath, isCoarsePointer }: Props) => {
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const resolvedChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const [overflowOpen, setOverflowOpen] = useState(false)

  const [navEl, setNavEl] = useState<HTMLElement | null>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)

  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)

  useEffect(() => {
    if (!navEl) {
      setMeasuredWidth(null)
      return
    }
    if (typeof ResizeObserver === 'undefined') return

    const sync = (width: number) => {
      if (width <= 0) return
      setMeasuredWidth((prev) => (prev !== null && Math.abs(prev - width) < 2 ? prev : width))
    }

    sync(navEl.clientWidth)
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) sync(entry.contentRect.width)
    })
    observer.observe(navEl)
    return () => observer.disconnect()
  }, [navEl])

  const openHeadingChat = useCallback((heading: HeadingBreadcrumbItem) => {
    const isFull = useDesktopPadGeometry.getState().effectiveLayout === 'full'
    headingChat.open({
      kind: 'heading',
      headingId: heading.id,
      scrollToHeading: !isFull,
      toggle: false,
      syncUrl: 'push'
    })
  }, [])

  const openChatContainerHandler = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      e.preventDefault()
      // The crumb href is the pad base for Copy link address; the click keeps the live filter.
      openHeadingChat(heading)
    },
    [openHeadingChat]
  )

  const scroll2Heading = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      e.preventDefault()
      if (effectiveLayout === 'full') {
        headingChat.setLayout('reveal-document', {
          focusMain: 'always',
          afterReveal: () => arriveAtHeading(heading.id)
        })
        return
      }
      headingChat.open({
        kind: 'heading',
        headingId: heading.id,
        scrollToHeading: true,
        toggle: false
      })
    },
    [effectiveLayout]
  )

  const isFull = effectiveLayout === 'full'
  const fallbackAvailPx =
    resolvedChatWidth > 0 ? Math.max(148, resolvedChatWidth - (isFull ? 250 : 180)) : 280
  const availPx = measuredWidth ?? fallbackAvailPx

  const { hidden: hiddenAncestors, visible: visibleTrail } = useMemo(() => {
    if (!headingPath || headingPath.length === 0) {
      return { hidden: [], visible: [] }
    }
    return solveSmartBreadcrumb(headingPath, availPx, {
      minLeafPx: 144,
      maxCrumbPx: isFull ? 204 : 164,
      isCoarsePointer
    })
  }, [headingPath, availPx, isFull, isCoarsePointer])

  if (headingId === workspaceId) {
    const docLabel = metadata.title || 'Document chat'
    return (
      <span
        title={docLabel}
        className={twMerge('text-base-content truncate text-sm font-semibold', className)}>
        {docLabel}
      </span>
    )
  }

  if (!headingPath || !headingId) {
    return <ChatroomBreadcrumbSkeleton variant="desktop" />
  }

  if (!headingPath.length) {
    return (
      <span
        className={twMerge(
          'text-base-content/60 min-w-0 flex-1 truncate text-sm font-medium',
          className
        )}>
        Removed section
      </span>
    )
  }

  const fullPathTitle = headingPath.map((h) => h.text).join(' › ')

  return (
    <nav
      ref={setNavEl}
      aria-label="Breadcrumb"
      data-bc-hidden-count={hiddenAncestors.length}
      className={twMerge('flex min-w-0 items-center overflow-hidden', className)}>
      <ol className="m-0 flex min-w-0 flex-1 list-none items-center gap-1 overflow-hidden p-0">
        {hiddenAncestors.length > 0 && (
          <li className="flex shrink-0 items-center gap-1">
            <DropdownMenu
              placement="bottom-start"
              onOpenChange={setOverflowOpen}
              className="max-w-72 min-w-44"
              trigger={({ ref, getProps }) => (
                <button
                  ref={ref}
                  type="button"
                  {...getProps({
                    'aria-label': `Show parent headings (${hiddenAncestors.length} hidden)`,
                    'aria-expanded': overflowOpen,
                    title: hiddenAncestors.map((h) => h.text).join(' › ')
                  })}
                  className="btn btn-ghost btn-xs rounded-field text-base-content/60 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary h-6 min-h-6 min-w-6 shrink-0 px-1 focus-visible:ring-2 focus-visible:outline-none pointer-coarse:h-7 pointer-coarse:min-h-7 pointer-coarse:min-w-7">
                  <Icons.moreHorizontal size={15} aria-hidden />
                </button>
              )}>
              {hiddenAncestors.map((ancestor, depth) => (
                <BreadcrumbOverflowRow
                  key={ancestor.id}
                  ancestor={ancestor}
                  depth={depth}
                  onSelect={openHeadingChat}
                />
              ))}
            </DropdownMenu>
            <Icons.chevronRight size={14} className="text-base-content/40 shrink-0" aria-hidden />
          </li>
        )}

        {visibleTrail.map((heading, index) => {
          const isLast = visibleTrail.length - 1 === index
          return (
            <li
              key={heading.id}
              className={twMerge(
                'flex min-w-0 items-center gap-1',
                isLast ? 'flex-1' : 'shrink-[100]'
              )}
              aria-current={isLast ? 'page' : undefined}>
              {index > 0 && (
                <Icons.chevronRight
                  size={14}
                  className="text-base-content/40 shrink-0"
                  aria-hidden
                />
              )}
              {isLast ? (
                <button
                  type="button"
                  onClick={(e) => scroll2Heading(e, heading)}
                  title={isFull ? `${fullPathTitle} · View in document` : fullPathTitle}
                  className="text-base-content hover:text-primary focus-visible:ring-primary rounded-field inline-flex max-w-full min-w-0 cursor-pointer items-center text-left text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none">
                  <span className="truncate">{heading.text}</span>
                </button>
              ) : (
                <a
                  onClick={(e) => openChatContainerHandler(e, heading)}
                  href={heading.url}
                  title={`Open ${heading.text}`}
                  className="text-base-content/60 hover:text-primary focus-visible:ring-primary rounded-field inline-flex max-w-[210px] min-w-0 items-center text-sm no-underline transition-colors focus-visible:ring-2 focus-visible:outline-none">
                  <span className="truncate">{heading.text}</span>
                </a>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
