import { formatDistanceToNow } from 'date-fns'

export const formatTimeAgo = (date: string) => {
  return formatDistanceToNow(new Date(date), { addSuffix: false })
}

/**
 * Relative timestamp shared by History rows and the Heading chat Section change line.
 * Returns an empty string for invalid dates so callers can omit the timestamp cleanly.
 */
export const formatRelativeTime = (date: Date | string, now: Date = new Date()): string => {
  const then = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(then.getTime())) return ''

  const diffMs = now.getTime() - then.getTime()
  const diffMin = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)

  if (diffMin < 1) return 'Just now'
  if (diffMin < 60) return `${diffMin} min ago`
  if (diffHours < 24) return `${diffHours} hour${diffHours > 1 ? 's' : ''} ago`
  if (diffDays === 1) return 'Yesterday'
  if (diffDays < 7) return `${diffDays} days ago`

  const locale = typeof navigator !== 'undefined' ? navigator.language : undefined
  return then.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric'
  })
}
