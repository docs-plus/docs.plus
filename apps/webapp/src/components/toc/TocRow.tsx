import { twMerge } from '@utils/twMerge'
import type { MouseEvent, ReactNode } from 'react'

import { TOC_DOM } from './tocDom'
import { useTocSurface } from './TocSurfaceContext'

const SECTION_CHANGED_TOOLTIP = 'Changed since you left · Right-click for section history'

type TocRowProps = {
  headingId: string
  className?: string
  titleClassName?: string
  /** Chat open for this heading — daisyUI `menu-active` */
  isActive?: boolean
  /** Scroll-spy — daisyUI `menu-focus` when not also chat-open */
  isFocused?: boolean
  /** Section edited since frozen visit Last left — passive 3 px left `info` bar */
  hasSectionChange?: boolean
  title: string
  /** Optional secondary line rendered inside `<a>`. */
  subtitle?: ReactNode
  /** Screen-reader status appended inside `<a>` (e.g. `, 3 unread, changed since you left`). */
  srSuffix?: string
  /** `title` is the `Heading N` fallback of an empty heading: paint it in placeholder ink. */
  titleIsPlaceholder?: boolean
  leading?: ReactNode
  trail?: ReactNode
  onTitleClick: (e: MouseEvent) => void
  /** Whole-row click target in Full Chat Mode; ignores fold chevrons, avatar stacks, and `<a>`. */
  onRowClick?: (e: MouseEvent) => void
  titleHref: string
}

/** Shared TOC item shell for heading rows and desktop sticky header. */
export function TocRow({
  headingId,
  className,
  titleClassName,
  isActive,
  isFocused,
  hasSectionChange = false,
  title,
  subtitle,
  srSuffix,
  titleIsPlaceholder = false,
  leading,
  trail,
  onTitleClick,
  onRowClick,
  titleHref
}: TocRowProps) {
  const { isDesktop, isFullChat, activeContextMenuId } = useTocSurface()

  const handleRowClick = onRowClick
    ? (e: MouseEvent<HTMLDivElement>) => {
        const target = e.target
        if (
          target instanceof Element &&
          target.closest(`.${TOC_DOM.foldBtn}, .avatar-group, .${TOC_DOM.rowLink}`)
        ) {
          return
        }
        onRowClick(e)
      }
    : undefined

  const titleNode = (
    <span
      className={twMerge(
        TOC_DOM.link,
        titleClassName,
        titleIsPlaceholder && 'text-[var(--pad-placeholder-ink)]'
      )}>
      {title}
    </span>
  )

  return (
    <div
      className={twMerge(
        TOC_DOM.row,
        'group relative min-w-0',
        isDesktop ? 'min-h-8' : 'min-h-11',
        isActive && 'menu-active',
        !isFullChat && !isActive && isFocused && 'menu-focus',
        isDesktop && activeContextMenuId === headingId && TOC_DOM.contextMenuActive,
        hasSectionChange && 'toc__row--changed',
        onRowClick && 'cursor-pointer',
        className
      )}
      data-id={headingId}
      data-section-changed={hasSectionChange ? 'true' : undefined}
      data-toc-tip={hasSectionChange && isDesktop ? SECTION_CHANGED_TOOLTIP : undefined}
      data-toc-tip-placement={hasSectionChange && isDesktop ? 'right' : undefined}
      onClick={handleRowClick}>
      {/* Leading + title fill 100% width; desktop trail floats in `.toc__trail-overlay`. */}
      <span className="flex min-h-5 shrink-0 items-center">{leading}</span>
      <a
        className={twMerge(
          TOC_DOM.rowLink,
          'min-w-0 text-pretty hyphens-auto whitespace-normal text-inherit no-underline'
        )}
        href={titleHref}
        data-id={headingId}
        aria-current={isFullChat && isActive ? 'true' : undefined}
        onClick={onTitleClick}>
        {subtitle ? (
          <span className="flex min-w-0 flex-col">
            {titleNode}
            {subtitle}
          </span>
        ) : (
          titleNode
        )}
        {srSuffix ? <span className="sr-only">{srSuffix}</span> : null}
      </a>
      {trail}
    </div>
  )
}
