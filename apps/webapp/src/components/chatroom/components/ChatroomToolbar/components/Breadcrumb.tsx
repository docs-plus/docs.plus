import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useState } from 'react'

import { useChatroomContext } from '../../../ChatroomContext'
import { useHeadingBreadcrumbPath } from '../../../hooks/useHeadingBreadcrumbPath'
import type { HeadingBreadcrumbItem } from '../../../utils/buildHeadingPath'
import { ChatroomBreadcrumbSkeleton } from '../../skeleton'

type Props = {
  className?: string
}

export const Breadcrumb = ({ className }: Props) => {
  const { variant } = useChatroomContext()
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const resolvedChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const headingPath = useHeadingBreadcrumbPath()
  const [overflowOpen, setOverflowOpen] = useState(false)

  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)

  const openChatContainerHandler = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      if (variant === 'mobile') return
      e.preventDefault()
      setOverflowOpen(false)
      const isFull = useDesktopPadGeometry.getState().effectiveLayout === 'full'
      // The crumb href is the pad base for Copy link address; the click keeps the live filter.
      headingChat.open({
        kind: 'heading',
        headingId: heading.id,
        scrollToHeading: !isFull,
        toggle: false,
        syncUrl: 'push'
      })
    },
    [variant]
  )

  const scroll2Heading = (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
    e.preventDefault()
    if (variant !== 'mobile' && effectiveLayout === 'full') {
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
  }

  if (headingId === workspaceId) {
    return (
      <span
        title={metadata.title || undefined}
        className={twMerge(
          'text-base-content min-w-0 flex-1 truncate text-sm font-medium',
          className
        )}>
        {metadata.title}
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

  // Collapse ancestors in Right Dock and narrower Full Chat widths so the leaf title never crushes.
  let hiddenAncestors: HeadingBreadcrumbItem[] = []
  let visibleTrail: HeadingBreadcrumbItem[] = headingPath
  const isConstrainedDesktop =
    variant !== 'mobile' &&
    (effectiveLayout === 'right' || effectiveLayout === 'full') &&
    resolvedChatWidth > 0
  if (isConstrainedDesktop && headingPath.length > 1) {
    const singleLeafThreshold = effectiveLayout === 'full' ? 620 : 460
    const twoItemThreshold = effectiveLayout === 'full' ? 920 : 768
    if (resolvedChatWidth < singleLeafThreshold) {
      hiddenAncestors = headingPath.slice(0, -1)
      visibleTrail = headingPath.slice(-1)
    } else if (resolvedChatWidth < twoItemThreshold && headingPath.length > 2) {
      hiddenAncestors = headingPath.slice(0, -2)
      visibleTrail = headingPath.slice(-2)
    }
  }

  return (
    <nav className={twMerge('flex min-w-0 flex-1', className)} aria-label="Breadcrumb">
      <ol className="flex min-w-0 flex-1 items-center gap-1">
        {hiddenAncestors.length > 0 && (
          <li className="flex shrink-0 items-center gap-1">
            <Popover
              placement="bottom-start"
              open={overflowOpen}
              onOpenChange={setOverflowOpen}
              offset={6}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Show parent headings"
                  title={hiddenAncestors.map((h) => h.text).join(' › ')}
                  onClick={() => setOverflowOpen((prev) => !prev)}
                  className="btn btn-ghost btn-xs rounded-field text-base-content/60 hover:text-base-content hover:bg-base-200 focus-visible:ring-primary h-7 min-h-7 min-w-7 px-1 focus-visible:ring-2 focus-visible:outline-none">
                  <Icons.moreHorizontal size={15} aria-hidden />
                </button>
              </PopoverTrigger>
              <PopoverContent
                className={twMerge(popoverPanelClassName, 'w-auto max-w-72 min-w-44 p-1.5')}>
                <ul className="flex flex-col gap-0.5">
                  {hiddenAncestors.map((ancestor, depth) => (
                    <li key={ancestor.id}>
                      <a
                        href={ancestor.url}
                        onClick={(e) => openChatContainerHandler(e, ancestor)}
                        style={{ paddingLeft: `${depth * 10 + 8}px` }}
                        className="rounded-field text-base-content/80 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary flex items-center gap-1.5 py-1.5 pr-2 text-sm no-underline transition-colors focus-visible:ring-2 focus-visible:outline-none">
                        <span className="truncate">{ancestor.text}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
            <Icons.chevronRight size={14} className="text-base-content/40 shrink-0" aria-hidden />
          </li>
        )}

        {visibleTrail.map((heading, index) => {
          const isLast = visibleTrail.length - 1 === index
          return (
            <li
              key={heading.id}
              className="flex min-w-0 items-center gap-1"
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
                  title={
                    variant !== 'mobile' && effectiveLayout === 'full'
                      ? 'View in document'
                      : heading.text
                  }
                  className="text-base-content hover:text-primary inline-flex min-w-0 items-center text-sm font-medium transition-colors">
                  <span className="truncate">{heading.text}</span>
                </button>
              ) : (
                <a
                  onClick={(e) => openChatContainerHandler(e, heading)}
                  href={heading.url}
                  title={heading.text}
                  className="text-base-content/60 hover:text-primary inline-flex min-w-0 items-center text-sm transition-colors">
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
