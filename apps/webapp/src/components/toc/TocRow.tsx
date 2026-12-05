import { twMerge } from '@utils/twMerge'
import type { MouseEvent, ReactNode } from 'react'

import { TOC_CLASSES } from './tocClasses'

const SECTION_CHANGED_TOOLTIP = 'Changed since you left · Right-click for changes'

type TocRowProps = {
  headingId: string
  className?: string
  titleClassName?: string
  /** Chat open for this heading — daisyUI `menu-active` */
  isActive?: boolean
  /** Scroll-spy — daisyUI `menu-focus` when not also chat-open */
  isFocused?: boolean
  /** Full Chat Mode: suppresses scroll-spy `menu-focus`, marks `aria-current="true"`, enables whole-row click. */
  isFullChat?: boolean
  /** Section edited since frozen visit Last left — passive 3 px left `success` bar */
  hasSectionChange?: boolean
  title: string
  /** Optional secondary line rendered inside `<a>` (keeps daisyUI's 3-grid-child contract). */
  subtitle?: ReactNode
  /** Screen-reader status appended inside `<a>` (e.g. `, 3 unread, changed since you left`). */
  srSuffix?: string
  /** `title` is the `Heading N` fallback of an empty heading: paint it in placeholder ink. */
  titleIsPlaceholder?: boolean
  density?: 'desktop' | 'mobile'
  leading?: ReactNode
  trail?: ReactNode
  onTitleClick: (e: MouseEvent) => void
  /** Whole-row click target in Full Chat Mode; ignores fold chevrons, avatar stacks, and the `<a>` itself. */
  onRowClick?: (e: MouseEvent) => void
  titleHref: string
}

/**
 * Menu item shell: leading | title | trail as three grid children so daisyUI
 * `.menu li > *` owns layout (no flex override). Shared by heading rows + desktop header.
 */
export function TocRow({
  headingId,
  className,
  titleClassName,
  isActive,
  isFocused,
  isFullChat = false,
  hasSectionChange = false,
  title,
  subtitle,
  srSuffix,
  titleIsPlaceholder = false,
  density = 'desktop',
  leading,
  trail,
  onTitleClick,
  onRowClick,
  titleHref
}: TocRowProps) {
  const handleRowClick = onRowClick
    ? (e: MouseEvent<HTMLDivElement>) => {
        const target = e.target
        if (
          target instanceof Element &&
          target.closest(`.${TOC_CLASSES.foldBtn}, .avatar-group, .${TOC_CLASSES.rowLink}`)
        ) {
          return
        }
        onRowClick(e)
      }
    : undefined

  return (
    <div
      className={twMerge(
        TOC_CLASSES.row,
        'group min-w-0',
        density === 'mobile' ? 'min-h-11' : 'min-h-8',
        isActive && 'menu-active',
        !isFullChat && !isActive && isFocused && 'menu-focus',
        hasSectionChange && TOC_CLASSES.rowChanged,
        onRowClick && 'cursor-pointer',
        className
      )}
      data-id={headingId}
      data-section-changed={hasSectionChange ? 'true' : undefined}
      data-toc-tip={hasSectionChange && density === 'desktop' ? SECTION_CHANGED_TOOLTIP : undefined}
      data-toc-tip-placement={hasSectionChange && density === 'desktop' ? 'right' : undefined}
      onClick={handleRowClick}>
      {/* Always three grid children so menu’s auto column lands on the title. */}
      <span className="flex min-h-5 shrink-0 items-center">{leading}</span>
      <a
        className={twMerge(
          TOC_CLASSES.rowLink,
          'min-w-0 text-pretty hyphens-auto whitespace-normal text-inherit no-underline'
        )}
        href={titleHref}
        data-id={headingId}
        aria-current={isFullChat && isActive ? 'true' : undefined}
        onClick={onTitleClick}>
        {subtitle ? (
          <span className="flex min-w-0 flex-col">
            <span
              className={twMerge(
                TOC_CLASSES.link,
                titleClassName,
                titleIsPlaceholder && 'text-[var(--pad-placeholder-ink)]'
              )}>
              {title}
            </span>
            {subtitle}
          </span>
        ) : (
          <span
            className={twMerge(
              TOC_CLASSES.link,
              titleClassName,
              titleIsPlaceholder && 'text-[var(--pad-placeholder-ink)]'
            )}>
            {title}
          </span>
        )}
        {srSuffix ? <span className="sr-only">{srSuffix}</span> : null}
      </a>
      {trail ?? <span />}
    </div>
  )
}
