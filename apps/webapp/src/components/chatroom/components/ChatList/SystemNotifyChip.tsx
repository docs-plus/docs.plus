import type { MessageRow } from '@components/chatroom/types/chat-items'
import type { ChatroomVariant } from '@components/chatroom/types/chatroom.types'
import { Avatar } from '@components/ui/Avatar'
import { DocsPlusIcon } from '@icons'
import { useStore } from '@stores'
import { getMetadataProperty } from '@utils/metadata'
import { twMerge } from '@utils/twMerge'
import { formatDistanceToNow } from 'date-fns'
import type { MouseEventHandler, ReactNode } from 'react'

import { useMentionClick } from '../../hooks/useMentionClick'

type Props = {
  message: MessageRow
  variant?: keyof ChatroomVariant
}

type ChipShellProps = {
  children: ReactNode
  dateAttr?: string
  onClick?: MouseEventHandler<HTMLDivElement>
}

const TIME_CLASS = 'text-base-content/60 shrink-0 text-[11px] leading-none whitespace-nowrap'

const NotifyUserAvatar = ({ message }: { message: MessageRow }) => {
  const ud = message.user_details
  const id = ud?.id ?? message.user_id
  if (!id) return null

  return <Avatar face={{ ...ud, id }} size="sm" className="shrink-0" />
}

const MentionLabel = ({ message, className }: { message: MessageRow; className?: string }) => {
  // Live join first. Realtime INSERT has no user_details, so fall back to the
  // snapshot the notice already stores (title_changed / user_join_workspace).
  const snapshot = getMetadataProperty<unknown>(message.metadata, 'user_name')
  const username =
    message.user_details?.username?.trim() || (typeof snapshot === 'string' ? snapshot.trim() : '')
  const fallback = message.user_details?.fullname?.trim() || 'someone'
  const label = username || fallback

  if (!username) {
    return <span className={twMerge('font-semibold', className)}>{label}</span>
  }

  if (!message.user_id) {
    return <span className={twMerge('font-semibold', className)}>@{username}</span>
  }

  return (
    <button
      type="button"
      className={twMerge(
        'mention rounded-field focus-visible:ring-primary cursor-pointer border-0 bg-transparent !p-0 font-semibold text-[var(--primary-ink)] hover:underline focus-visible:ring-2 focus-visible:outline-none',
        className
      )}
      data-type="mention"
      data-id={message.user_id}
      data-label={username}>
      @{username}
    </button>
  )
}

const DesktopChip = ({ children, dateAttr, onClick }: ChipShellProps) => (
  <div
    className="msg_card my-2 flex w-full justify-center px-4 pb-1 group-data-[chat-layout=full]/chat:px-6"
    data-msg-date={dateAttr}
    onClick={onClick}>
    <div className="bg-info/10 inline-flex max-w-[90%] flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 rounded-full px-3 py-1.5 text-center text-xs leading-relaxed group-data-[chat-layout=full]/chat:max-w-[min(44rem,100%)]">
      {children}
    </div>
  </div>
)

type MobileChipProps = ChipShellProps & {
  message?: MessageRow
  showAvatar?: boolean
}

const MobileChip = ({
  message,
  children,
  dateAttr,
  onClick,
  showAvatar = false
}: MobileChipProps) => (
  <div
    className="msg_card my-6 flex w-full items-center justify-center px-3 pb-1"
    data-msg-date={dateAttr}>
    <div
      className="border-info/15 bg-info/10 text-base-content rounded-field flex w-[94%] max-w-[94%] min-w-0 items-start gap-2.5 border px-3 py-2.5 text-xs leading-snug"
      onClick={onClick}>
      {showAvatar && message ? <NotifyUserAvatar message={message} /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  </div>
)

const MobileTimedRow = ({
  timeAgo,
  align = 'start',
  children
}: {
  timeAgo: string
  align?: 'start' | 'center'
  children: ReactNode
}) => (
  <div
    className={twMerge(
      'flex justify-between gap-3',
      align === 'center' ? 'items-center' : 'items-start'
    )}>
    <div className="min-w-0 flex-1">{children}</div>
    {timeAgo ? <span className={TIME_CLASS}>{timeAgo}</span> : null}
  </div>
)

export const SystemNotifyChip = ({ message, variant = 'desktop' }: Props) => {
  const docMetadata = useStore((state) => state.settings.metadata)
  const handleMentionClick = useMentionClick()
  const isMobile = variant === 'mobile'

  const metadataType = getMetadataProperty<string>(message.metadata, 'type')
  if (metadataType === 'user_join_channel') return null

  const timeAgo = message.created_at
    ? formatDistanceToNow(new Date(message.created_at), { addSuffix: true })
    : ''
  const dateAttr = (message.created_at ?? '').slice(0, 10) || undefined

  switch (metadataType) {
    case 'user_join_workspace': {
      const docTitle = docMetadata?.title ?? 'this document'

      if (isMobile) {
        return (
          <MobileChip message={message} dateAttr={dateAttr} onClick={handleMentionClick} showAvatar>
            <MobileTimedRow timeAgo={timeAgo}>
              <p>
                <MentionLabel message={message} />
                <span className="text-base-content/70"> joined</span>
              </p>
            </MobileTimedRow>
            <p className="mt-1.5 flex min-w-0 items-center gap-1.5">
              <DocsPlusIcon size={14} className="shrink-0" />
              <span className="truncate font-medium">{docTitle}</span>
            </p>
          </MobileChip>
        )
      }

      return (
        <DesktopChip dateAttr={dateAttr} onClick={handleMentionClick}>
          <MentionLabel message={message} />
          <span>joined</span>
          <span className="inline-flex items-center gap-1">
            <DocsPlusIcon size={12} />
            <span className="font-medium">{docTitle}</span>
          </span>
          <span>— {timeAgo}</span>
        </DesktopChip>
      )
    }

    case 'title_changed': {
      const titleFrom = getMetadataProperty<string>(message.metadata, 'title_from') ?? ''
      const titleTo = getMetadataProperty<string>(message.metadata, 'title_to') ?? ''

      if (isMobile) {
        return (
          <MobileChip message={message} dateAttr={dateAttr} onClick={handleMentionClick} showAvatar>
            <MobileTimedRow timeAgo={timeAgo}>
              <p>
                <MentionLabel message={message} />
                <span className="text-base-content/70"> renamed this document</span>
              </p>
            </MobileTimedRow>
            <p className="mt-1.5 min-w-0 break-words">
              <span className="font-medium">&ldquo;{titleFrom}&rdquo;</span>
              <span className="text-base-content/50 mx-1.5" aria-hidden>
                →
              </span>
              <span className="font-medium">&ldquo;{titleTo}&rdquo;</span>
            </p>
          </MobileChip>
        )
      }

      return (
        <DesktopChip dateAttr={dateAttr} onClick={handleMentionClick}>
          <MentionLabel message={message} />
          <span>renamed this document</span>
          <span className="font-medium break-words">&ldquo;{titleFrom}&rdquo;</span>
          <span aria-hidden>→</span>
          <span className="font-medium break-words">&ldquo;{titleTo}&rdquo;</span>
          <span>— {timeAgo}</span>
        </DesktopChip>
      )
    }

    case 'channel_created':
      if (isMobile) {
        return (
          <MobileChip dateAttr={dateAttr}>
            <MobileTimedRow timeAgo={timeAgo} align="center">
              <span className="font-medium">Heading created</span>
            </MobileTimedRow>
          </MobileChip>
        )
      }

      return <DesktopChip dateAttr={dateAttr}>Heading created — {timeAgo}</DesktopChip>

    default:
      if (isMobile) {
        return (
          <MobileChip message={message} dateAttr={dateAttr} showAvatar={!!message.user_id}>
            <MobileTimedRow timeAgo={timeAgo}>
              <span>{message.content}</span>
            </MobileTimedRow>
          </MobileChip>
        )
      }

      return (
        <DesktopChip dateAttr={dateAttr}>
          {message.content}
          {timeAgo ? <> — {timeAgo}</> : null}
        </DesktopChip>
      )
  }
}
