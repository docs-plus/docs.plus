import Button from '@components/ui/Button'
import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Tooltip } from '@components/ui/Tooltip'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import type { HeadingBreadcrumbItem } from '../../../utils/buildHeadingPath'
import { ChatroomBreadcrumbSkeleton } from '../../skeleton'
import {
  type BreadcrumbFontMetrics,
  createCrumbTextMeasurer,
  solveSmartBreadcrumb
} from '../utils/solveSmartBreadcrumb'

const DEPTH_INDENT_CLASSES = ['pl-2.5', 'pl-5', 'pl-8', 'pl-11'] as const

type Props = {
  className?: string
  headingPath: HeadingBreadcrumbItem[] | null
  isCoarsePointer: boolean
}

type OverflowRowProps = {
  ancestor: HeadingBreadcrumbItem
  depth: number
  isRoot: boolean
  onSelect: (ancestor: HeadingBreadcrumbItem) => void
}

const BreadcrumbChevron = () => (
  <Icons.chevronRight
    size={14}
    className="text-base-content/40 shrink-0 stroke-[1.75] rtl:rotate-180"
    aria-hidden
  />
)

const BreadcrumbOverflowRow = ({ ancestor, depth, isRoot, onSelect }: OverflowRowProps) => {
  const { setIsOpen } = useContextMenuContext()
  const Icon = isRoot ? Icons.fileText : Icons.heading
  const indentClass = DEPTH_INDENT_CLASSES[Math.min(depth, DEPTH_INDENT_CLASSES.length - 1)]

  return (
    <MenuItem
      onClick={() => {
        setIsOpen(false)
        onSelect(ancestor)
      }}>
      <ContextMenuRow
        icon={<Icon size={16} className="stroke-[1.75]" aria-hidden />}
        className={twMerge('py-1.5 pointer-coarse:py-2.5', indentClass)}>
        <span className="line-clamp-2 break-words" title={ancestor.text}>
          <bdi>{ancestor.text}</bdi>
        </span>
      </ContextMenuRow>
    </MenuItem>
  )
}

type OverflowMenuProps = {
  hiddenAncestors: readonly HeadingBreadcrumbItem[]
  rootId: string
  onSelect: (ancestor: HeadingBreadcrumbItem) => void
}

function sameAncestors(
  prev: readonly HeadingBreadcrumbItem[],
  next: readonly HeadingBreadcrumbItem[]
): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i]?.id !== next[i]?.id || prev[i]?.text !== next[i]?.text) return false
  }
  return true
}

const BreadcrumbOverflowMenu = memo(
  ({ hiddenAncestors, rootId, onSelect }: OverflowMenuProps) => {
    const [overflowOpen, setOverflowOpen] = useState(false)
    const hiddenCount = hiddenAncestors.length
    const ariaLabel = `Show ${hiddenCount} hidden parent ${hiddenCount === 1 ? 'heading' : 'headings'}`
    const previewTrail = hiddenAncestors.map((h) => h.text).join(' › ')

    return (
      <li className="flex shrink-0 items-center">
        <DropdownMenu
          placement="bottom-start"
          onOpenChange={setOverflowOpen}
          className="max-w-[min(20rem,calc(100vw-1rem))] min-w-52"
          trigger={({ ref, getProps }) => (
            <Button
              ref={ref}
              variant="ghost"
              shape="square"
              size="sm"
              startIcon={Icons.moreHorizontal}
              iconSize={16}
              tooltip={overflowOpen ? undefined : previewTrail}
              tooltipPlacement="bottom"
              {...getProps({
                'aria-label': ariaLabel,
                'aria-expanded': overflowOpen
              })}
              className={twMerge(
                'text-base-content/70 hover:bg-base-200 hover:text-base-content active:bg-base-300 focus-visible:ring-primary rounded-field size-7 min-h-7 min-w-7 shrink-0 p-0 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]',
                overflowOpen && 'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)]'
              )}
            />
          )}>
          {hiddenAncestors.map((ancestor, depth) => (
            <BreadcrumbOverflowRow
              key={ancestor.id}
              ancestor={ancestor}
              depth={depth}
              isRoot={ancestor.id === rootId}
              onSelect={onSelect}
            />
          ))}
        </DropdownMenu>
        <BreadcrumbChevron />
      </li>
    )
  },
  (prev, next) =>
    prev.rootId === next.rootId &&
    prev.onSelect === next.onSelect &&
    sameAncestors(prev.hiddenAncestors, next.hiddenAncestors)
)

BreadcrumbOverflowMenu.displayName = 'BreadcrumbOverflowMenu'

function readNavFontMetrics(el: HTMLElement): BreadcrumbFontMetrics {
  const style = window.getComputedStyle(el)
  const parsedSize = Number.parseFloat(style.fontSize)
  const parsedTracking = Number.parseFloat(style.letterSpacing)
  return {
    fontSizePx: Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : 14,
    fontFamily: style.fontFamily || 'Helvetica, Arial, sans-serif',
    letterSpacingPx: Number.isFinite(parsedTracking) ? parsedTracking : 0
  }
}

function sameFontMetrics(a: BreadcrumbFontMetrics | null, b: BreadcrumbFontMetrics): boolean {
  return (
    a !== null &&
    a.fontSizePx === b.fontSizePx &&
    a.fontFamily === b.fontFamily &&
    (a.letterSpacingPx ?? 0) === (b.letterSpacingPx ?? 0)
  )
}

function resolveFallbackAvailPx(isFull: boolean, isCoarsePointer: boolean): number {
  const g = useDesktopPadGeometry.getState()
  const controlsPx = isFull ? (isCoarsePointer ? 276 : 252) : isCoarsePointer ? 192 : 176
  const panelWidthPx =
    g.effectiveLayout === 'bottom'
      ? g.editorWidth > 0
        ? g.editorWidth - (g.effectiveTocIsRail ? 0 : g.effectiveTocWidth)
        : 0
      : g.effectiveLayout === 'full'
        ? g.effectiveFeedWidth || g.effectiveChatWidth
        : g.effectiveChatWidth

  if (panelWidthPx <= 0) return g.effectiveLayout === 'bottom' ? 640 : 280
  return Math.max(148, Math.floor(panelWidthPx - controlsPx))
}

export const Breadcrumb = ({ className, headingPath, isCoarsePointer }: Props) => {
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)

  const [navEl, setNavEl] = useState<HTMLElement | null>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null)
  const [fontMetrics, setFontMetrics] = useState<BreadcrumbFontMetrics | null>(null)
  const leafBtnRef = useRef<HTMLButtonElement | null>(null)
  const focusRescueRafRef = useRef<number | null>(null)

  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)

  useEffect(() => {
    return () => {
      if (focusRescueRafRef.current !== null) cancelAnimationFrame(focusRescueRafRef.current)
    }
  }, [])

  useLayoutEffect(() => {
    if (!navEl) {
      setMeasuredWidth(null)
      return
    }

    const syncFont = () => {
      const next = readNavFontMetrics(navEl)
      setFontMetrics((prev) => (sameFontMetrics(prev, next) ? prev : next))
    }

    const syncWidth = (rawWidth: number) => {
      const next = Math.floor(rawWidth)
      if (next <= 0) return
      setMeasuredWidth((prev) => (prev === next ? prev : next))
    }

    syncFont()
    syncWidth(navEl.getBoundingClientRect().width)

    let cancelled = false
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) syncFont()
      })
    }

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelled = true
      }
    }

    let rafId: number | null = null
    let pendingWidth = 0

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const width = entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width
      if (width <= 0) return
      pendingWidth = width
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        syncWidth(pendingWidth)
      })
    })
    observer.observe(navEl)

    return () => {
      cancelled = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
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

  const selectOverflowAncestor = useCallback(
    (ancestor: HeadingBreadcrumbItem) => {
      openHeadingChat(ancestor)
      if (focusRescueRafRef.current !== null) cancelAnimationFrame(focusRescueRafRef.current)
      focusRescueRafRef.current = requestAnimationFrame(() => {
        focusRescueRafRef.current = null
        if (
          document.activeElement === document.body ||
          document.activeElement === document.documentElement
        ) {
          leafBtnRef.current?.focus({ preventScroll: true })
        }
      })
    },
    [openHeadingChat]
  )

  const openChatContainerHandler = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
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

  const normalizedPath = useMemo(() => {
    if (!headingPath) return null
    if (headingPath.every((item) => item.text.length > 0 && item.text === item.text.trim())) {
      return headingPath
    }
    return headingPath.map((item) => ({
      ...item,
      text: item.text.trim() || 'Untitled section'
    }))
  }, [headingPath])

  const measureText = useMemo(
    () => createCrumbTextMeasurer(fontMetrics ?? undefined),
    [fontMetrics]
  )

  const isFull = effectiveLayout === 'full'
  const availPx = measuredWidth ?? resolveFallbackAvailPx(isFull, isCoarsePointer)

  const { hidden: hiddenAncestors, visible: visibleTrail } = useMemo(() => {
    if (!normalizedPath || normalizedPath.length === 0) {
      return { hidden: [], visible: [] }
    }
    return solveSmartBreadcrumb(normalizedPath, availPx, {
      isCoarsePointer,
      measureText
    })
  }, [normalizedPath, availPx, isCoarsePointer, measureText])

  if (headingId === workspaceId) {
    const docLabel = metadata.title || 'Document chat'
    return (
      <span
        title={docLabel}
        className={twMerge(
          'text-base-content inline-flex h-7 min-w-0 flex-1 items-center text-sm font-semibold pointer-coarse:h-9',
          className
        )}>
        <span className="truncate">
          <bdi>{docLabel}</bdi>
        </span>
      </span>
    )
  }

  if (!normalizedPath || !headingId) {
    return <ChatroomBreadcrumbSkeleton variant="desktop" />
  }

  if (!normalizedPath.length) {
    return (
      <span
        className={twMerge(
          'text-base-content/60 inline-flex h-7 min-w-0 flex-1 items-center truncate text-sm font-medium pointer-coarse:h-9',
          className
        )}>
        Removed section
      </span>
    )
  }

  const rootId = normalizedPath[0].id
  const leafActionLabel = isFull ? 'View in document' : 'Jump to section'

  return (
    <nav
      ref={setNavEl}
      aria-label="Breadcrumb"
      data-bc-hidden-count={hiddenAncestors.length}
      className={twMerge('flex w-full min-w-0 flex-1 items-center text-sm', className)}>
      <ol className="m-0 -ml-1.5 flex min-w-0 flex-1 list-none items-center gap-0 p-0">
        {hiddenAncestors.length > 0 && (
          <BreadcrumbOverflowMenu
            hiddenAncestors={hiddenAncestors}
            rootId={rootId}
            onSelect={selectOverflowAncestor}
          />
        )}

        {visibleTrail.map((crumb, index) => {
          const isLast = visibleTrail.length - 1 === index
          const heading = crumb.item

          if (isLast) {
            const leafTooltip = crumb.truncated ? (
              <span className="flex flex-col gap-0.5">
                <span className="font-medium break-words">
                  <bdi>{heading.text}</bdi>
                </span>
                <span className="opacity-75">{leafActionLabel}</span>
              </span>
            ) : (
              leafActionLabel
            )

            return (
              <li key={heading.id} className="flex min-w-0 flex-1 items-center">
                {index > 0 && <BreadcrumbChevron />}
                <Tooltip placement="bottom" title={leafTooltip}>
                  <button
                    ref={leafBtnRef}
                    type="button"
                    aria-current="page"
                    onClick={(e) => scroll2Heading(e, heading)}
                    className="text-base-content hover:bg-base-200 active:bg-base-300 focus-visible:ring-primary rounded-field inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center px-1.5 text-left text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none pointer-coarse:h-9">
                    <span className="truncate">
                      <bdi>{heading.text}</bdi>
                    </span>
                  </button>
                </Tooltip>
              </li>
            )
          }

          const ancestorLink = (
            <a
              onClick={(e) => openChatContainerHandler(e, heading)}
              href={heading.url}
              style={
                crumb.maxWidthPx !== undefined ? { maxWidth: `${crumb.maxWidthPx}px` } : undefined
              }
              className="text-base-content/60 hover:bg-base-200 hover:text-base-content active:bg-base-300 focus-visible:ring-primary rounded-field [[data-theme='docsplus-dark-hc']_&]:text-base-content/70 inline-flex h-7 min-w-0 items-center px-1.5 text-sm font-normal no-underline transition-colors focus-visible:ring-2 focus-visible:outline-none pointer-coarse:h-9">
              <span className="truncate">
                <bdi>{heading.text}</bdi>
              </span>
            </a>
          )

          return (
            <li key={heading.id} className="flex min-w-0 shrink-0 items-center">
              {index > 0 && <BreadcrumbChevron />}
              {crumb.truncated ? (
                <Tooltip placement="bottom" title={heading.text}>
                  {ancestorLink}
                </Tooltip>
              ) : (
                ancestorLink
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
