import UnreadBadge, { type UnreadBadgeSize } from '@components/ui/UnreadBadge'
import { twMerge } from '@utils/twMerge'

export interface NotificationBellBadgeProps {
  direct: number
  passive: number
  size?: UnreadBadgeSize
  badgeClassName?: string
  dotClassName?: string
}

/** Accessible bell label summarizing direct interrupts vs passive unread updates. */
export function notificationBellAriaLabel(direct: number, passive: number): string {
  if (direct > 0 && passive > 0) {
    return `Notifications, ${direct} unread and ${passive} updates`
  }
  if (direct > 0) {
    return `Notifications, ${direct} unread`
  }
  if (passive > 0) {
    return `Notifications, ${passive} unread updates`
  }
  return 'Notifications'
}

/**
 * Calm bell indicator:
 * - Numeric red badge ONLY when direct interrupts (`mention`, `reply`, `channel_event`, `system_alert`) > 0.
 * - Calm subtle dot when only passive updates (`content_change`, `reaction`, `message`) are unread.
 * - Bare bell when all caught up.
 */
export function NotificationBellBadge({
  direct,
  passive,
  size = 'sm',
  badgeClassName,
  dotClassName
}: NotificationBellBadgeProps) {
  if (direct > 0) {
    return (
      <UnreadBadge
        count={direct}
        size={size}
        variant="error"
        className={twMerge('pointer-events-none', badgeClassName)}
      />
    )
  }

  if (passive > 0) {
    return (
      <span
        aria-hidden="true"
        className={twMerge(
          'bg-primary ring-base-100 animate-badge-entry pointer-events-none size-2 rounded-full ring-2',
          dotClassName
        )}
      />
    )
  }

  return null
}
