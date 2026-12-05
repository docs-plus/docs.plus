import { twMerge } from '@utils/twMerge'
import { format, parseISO } from 'date-fns'

type DayProps = {
  variant: 'day'
  date: string
  className?: string
  floating?: boolean
}

type UnreadProps = {
  variant: 'unread'
  className?: string
}

type Props = DayProps | UnreadProps

function formatFeedDayLabel(isoDate: string) {
  return format(parseISO(isoDate), 'd MMM yyyy')
}

export function FeedSeparator(props: Props) {
  if (props.variant === 'unread') {
    return (
      <div
        role="separator"
        aria-label="New messages"
        className={twMerge(
          'feed-separator feed-separator--unread flex w-full items-center gap-3 px-4 py-2 group-data-[chat-layout=full]/chat:mx-auto group-data-[chat-layout=full]/chat:max-w-[52rem]',
          props.className
        )}>
        <span className="bg-error/40 h-px flex-1" aria-hidden />
        <span className="shrink-0 text-xs font-semibold text-[var(--error-ink)]">New messages</span>
        <span className="bg-error/40 h-px flex-1" aria-hidden />
      </div>
    )
  }

  const { date, className, floating } = props
  return (
    <div
      className={twMerge(
        'date_chip feed-separator feed-separator--day flex w-full items-center gap-3 px-4 py-2 group-data-[chat-layout=full]/chat:mx-auto group-data-[chat-layout=full]/chat:max-w-[52rem]',
        floating && 'pointer-events-none',
        className
      )}
      {...(floating ? {} : { 'data-msg-date': date })}>
      <span className="bg-base-300/80 h-px flex-1" aria-hidden />
      <span className="text-base-content/60 shrink-0 text-xs font-semibold">
        {formatFeedDayLabel(date)}
      </span>
      <span className="bg-base-300/80 h-px flex-1" aria-hidden />
    </div>
  )
}
