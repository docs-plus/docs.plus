import { twMerge } from '@utils/twMerge'

import RollingNumber from './RollingNumber'

export type UnreadBadgeSize = 'xs' | 'sm' | 'md' | 'lg'
/** `'tint'` for Tier 2 ambient chat/section unreads; `'error'` strictly for Tier 1 direct interrupts (#862). */
export type UnreadBadgeVariant = 'tint' | 'error'

export interface UnreadBadgeProps {
  count: number
  max?: number
  size?: UnreadBadgeSize
  variant?: UnreadBadgeVariant
  /** Hide from the accessibility tree when a parent control already announces the count. */
  'aria-hidden'?: boolean
  className?: string
}

const sizeClasses: Record<UnreadBadgeSize, string> = {
  xs: 'text-[10px] min-w-4 h-4 px-1',
  sm: 'text-xs min-w-5 h-5 px-1.5',
  md: 'text-xs min-w-6 h-6 px-2',
  lg: 'text-sm min-w-7 h-7 px-2'
}

const variantClasses: Record<UnreadBadgeVariant, string> = {
  tint: 'bg-[var(--unread-bg)] text-[var(--primary-ink)] shadow-[var(--unread-ring)]',
  error: 'bg-error text-error-content'
}

const UnreadBadge = ({
  count,
  max = 99,
  size = 'sm',
  variant = 'tint',
  'aria-hidden': ariaHidden,
  className
}: UnreadBadgeProps) => {
  if (count <= 0) return null

  return (
    <span
      aria-hidden={ariaHidden || undefined}
      className={twMerge(
        // Mount-scoped entry: count <= 0 unmounts, so it replays on each 0→N transition.
        'badge animate-badge-entry inline-flex items-center justify-center rounded-full border-0 leading-none font-semibold',
        sizeClasses[size],
        variantClasses[variant],
        className
      )}>
      {/* The reels render every digit 0-9, so they stay out of the tree; the text is the one name. */}
      <span className="inline-flex" aria-hidden>
        <RollingNumber value={count} max={max} />
      </span>
      {!ariaHidden && <span className="sr-only">{`${count} unread`}</span>}
    </span>
  )
}

export default UnreadBadge
