import { useBusyAction } from '@components/chatroom/hooks/useBusyAction'
import { backlogCount } from '@components/chatroom/utils/backlogCount'
import Button from '@components/ui/Button'
import UnreadBadge from '@components/ui/UnreadBadge'
import { Icons } from '@icons'
import { useAuthStore } from '@stores'
import { twMerge } from '@utils/twMerge'

export type JumpToPresentButtonProps = {
  atBottom: boolean
  /** Fetches the tail window; the chip shows the busy spinner until it settles. */
  onTap: () => Promise<void>
  /** Session-local count of arrivals while scrolled away from the tail. */
  newCount: number
  /** Persisted unread count from channel_members.unread_message_count. */
  unreadCount: number
  hasMention?: boolean
  /** When the top new-messages banner is visible, use a neutral chip. */
  subdued?: boolean
}

export const JumpToPresentButton = ({
  atBottom,
  onTap,
  newCount,
  unreadCount,
  hasMention = false,
  subdued = false
}: JumpToPresentButtonProps) => {
  const isAuthed = !!useAuthStore((state) => state.profile?.id)
  const [busy, jump] = useBusyAction(onTap)
  if (atBottom) return null
  const count = backlogCount(unreadCount, newCount)
  const showUnreadCount = isAuthed && !subdued && count > 0
  return (
    <Button
      onClick={() => void jump()}
      loading={busy}
      onPointerDown={(e) => e.preventDefault()}
      variant={subdued ? 'neutral' : 'primary'}
      shape="circle"
      className={twMerge(
        'absolute right-2 bottom-3 z-40 group-data-[chat-layout=full]/chat:right-5 group-data-[chat-layout=full]/chat:bottom-4 motion-safe:animate-[doc-region-in_200ms_ease-out_both]',
        subdued && 'bg-base-300 border-base-300 border'
      )}
      aria-label={
        hasMention ? 'Jump to latest messages (includes mentions)' : 'Jump to latest messages'
      }
      data-key="jump-to-present"
      data-mention={hasMention ? 'true' : 'false'}
      startIcon={
        <Icons.chevronDown
          size={20}
          className={subdued ? 'text-base-content' : 'text-primary-content'}
        />
      }>
      {isAuthed && hasMention && (
        <span
          aria-hidden="true"
          className={twMerge(
            'badge badge-error text-error-content animate-badge-entry ring-base-100 absolute -top-1 inline-flex size-5 items-center justify-center rounded-full border-0 p-0 text-xs leading-none font-bold ring-2',
            showUnreadCount ? '-left-1' : '-right-1'
          )}>
          @
        </span>
      )}
      {isAuthed && !subdued && (
        <UnreadBadge count={count} size="sm" variant="error" className="absolute -top-1 -right-1" />
      )}
    </Button>
  )
}
