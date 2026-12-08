import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useChatroomContext } from '../../../ChatroomContext'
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
  const { variant } = useChatroomContext()
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const resolvedChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const [overflowOpen, setOverflowOpen] = useState(false)

  const navRef = useRef<HTMLElement>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)

  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)

  useEffect(() => {
    const el = navRef.current
    if (!el || typeof ResizeObserver === 'undefined') return

    const sync = (width: number) => {
      if (width <= 0) return
      setMeasuredWidth((prev) => (prev !== null && Math.abs(prev - width) < 2 ? prev : width))
    }

    sync(el.clientWidth)
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) sync(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [headingId, effectiveLayout])

  const openHeadingChat = useCallback(
    (heading: HeadingBreadcrumbItem) => {
      if (variant === 'mobile') return
      const isFull = useDesktopPadGeometry.getState().effectiveLayout === 'full'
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

  const openChatContainerHandler = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      if (variant === 'mobile') return
      e.preventDefault()
      // The crumb href is the pad base for Copy link address; the click keeps the live filter.
      openHeadingChat(heading)
    },
    [variant, openHeadingChat]
  )

  const scroll2Heading = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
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
    },
    [variant, effectiveLayout]
  )

  const isFull = effectiveLayout === 'full'
  const fallbackAvailPx =
    resolvedChatWidth > 0 ? Math.max(148, resolvedChatWidth - (isFull ? 250 : 180)) : 280
  const availPx = measuredWidth ?? fallbackAvailPx

  const { hidden: hiddenAncestors, visible: visibleTrail } = useMemo(() => {
    if (!headingPath || headingPath.length === 0) {
      return { hidden: [] as HeadingBreadcrumbItem[], visible: [] as HeadingBreadcrumbItem[] }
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
        className={twMerge(
          'text-base-content inline-flex h-6 min-w-0 items-center truncate text-sm leading-5 font-semibold tracking-[-0.01em] pointer-coarse:h-7',
          className
        )}>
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
          'text-base-content/60 inline-flex h-6 min-w-0 items-center truncate text-sm leading-5 font-medium pointer-coarse:h-7',
          className
        )}>
        Removed section
      </span>
    )
  }

  const fullPathTitle = headingPath.map((h) => h.text).join(' › ')

  return (
    <nav
      ref={navRef}
      aria-label="Breadcrumb"
      data-bc-hidden-count={hiddenAncestors.length}
      className={twMerge(
        '-ml-[5px] flex h-6 max-w-[calc(100%+5px)] min-w-0 items-center overflow-hidden pointer-coarse:h-7',
        className
      )}>
      <ol className="m-0 flex min-w-0 flex-1 list-none items-center gap-0.5 overflow-hidden p-0">
        {hiddenAncestors.length > 0 && (
          <li className="flex shrink-0 items-center gap-0.5">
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
                  className="rounded-field text-base-content/60 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary/55 inline-flex size-6 min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset pointer-coarse:size-7 pointer-coarse:min-h-7 pointer-coarse:min-w-7">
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
            <span
              aria-hidden="true"
              className="text-base-content/40 shrink-0 text-xs leading-5 select-none">
              ›
            </span>
          </li>
        )}

        {visibleTrail.map((heading, index) => {
          const isLast = visibleTrail.length - 1 === index
          return (
            <li
              key={heading.id}
              className={twMerge(
                'flex min-w-0 items-center gap-0.5',
                isLast ? 'flex-1' : 'shrink-[100]'
              )}
              aria-current={isLast ? 'page' : undefined}>
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className="text-base-content/40 shrink-0 text-xs leading-5 select-none">
                  ›
                </span>
              )}
              {isLast ? (
                <button
                  type="button"
                  onClick={(e) => scroll2Heading(e, heading)}
                  title={
                    variant !== 'mobile' && isFull
                      ? `${fullPathTitle} · View in document`
                      : fullPathTitle
                  }
                  className="rounded-field text-base-content hover:bg-base-200 focus-visible:ring-primary/55 inline-flex h-6 min-h-6 max-w-full min-w-0 cursor-pointer items-center truncate px-[5px] text-left text-sm leading-5 font-semibold tracking-[-0.01em] transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset pointer-coarse:h-7 pointer-coarse:min-h-7">
                  <span className="truncate">{heading.text}</span>
                </button>
              ) : (
                <a
                  onClick={(e) => openChatContainerHandler(e, heading)}
                  href={heading.url}
                  title={`Open ${heading.text}`}
                  className="rounded-field text-base-content/60 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary/55 inline-flex h-6 min-h-6 max-w-[210px] min-w-0 items-center truncate px-[5px] text-xs leading-5 font-normal no-underline transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset pointer-coarse:h-7 pointer-coarse:min-h-7">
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
