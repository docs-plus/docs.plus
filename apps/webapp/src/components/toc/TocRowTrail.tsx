import { AvatarStack } from '@components/ui/AvatarStack'
import UnreadBadge from '@components/ui/UnreadBadge'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'
import type { MouseEvent } from 'react'

import { TOC_CLASSES } from './tocClasses'

type TocRowTrailProps = {
  headingId: string
  /** Section heading or document title so each chat trigger has a distinct accessible name. */
  headingTitle?: string
  unreadCount: number
  isActive: boolean
  /** Full Chat Mode: omits the nested chat trigger button and renders pure visual channel status. */
  isFullChat?: boolean
  /** Full Chat Mode Tier 3: channel has messages, show quiet persistent chat glyph. */
  hasMessages?: boolean
  /** Full Chat Mode folded parent with at least one unread descendant. */
  hasFoldedUnread?: boolean
  /** Desktop rows: presence stack, pointer cursor, and delegated TOC tooltip. Phone rows omit all three. */
  showPresence?: boolean
  triggerClassName?: string
  onChatClick: (e: MouseEvent) => void
  tooltipPlacement?: 'top' | 'left'
  maxAvatars?: number
}

export function TocRowTrail({
  headingId,
  headingTitle,
  unreadCount,
  isActive,
  isFullChat = false,
  hasMessages = false,
  hasFoldedUnread = false,
  showPresence = false,
  triggerClassName,
  onChatClick,
  tooltipPlacement = 'top',
  maxAvatars = 4
}: TocRowTrailProps) {
  const presentUsers = usePresentUsers(showPresence ? headingId : '')
  const trimmedTitle = headingTitle?.trim()
  const chatAriaLabel = trimmedTitle
    ? unreadCount > 0
      ? `Open chat for ${trimmedTitle}, ${unreadCount} unread`
      : `Open chat for ${trimmedTitle}`
    : unreadCount > 0
      ? `${unreadCount} unread — open chat`
      : 'Open chat'

  return (
    <span className="relative flex shrink-0 items-center gap-1.5">
      {isFullChat ? (
        unreadCount > 0 ? (
          <UnreadBadge count={unreadCount} size="sm" variant="error" aria-hidden="true" />
        ) : hasFoldedUnread ? (
          <span
            className="inline-flex size-4 items-center justify-center"
            data-toc-tip="Unread messages inside"
            data-toc-tip-placement={tooltipPlacement}
            aria-hidden="true">
            <span className="bg-error size-2 rounded-full" />
          </span>
        ) : hasMessages || isActive ? (
          <Icons.chatroom
            aria-hidden
            size={16}
            className={twMerge('shrink-0', isActive ? 'text-current' : 'text-base-content/50')}
          />
        ) : null
      ) : (
        <button
          type="button"
          className={twMerge(
            TOC_CLASSES.chatTrigger,
            'flex items-center justify-center',
            showPresence ? unreadCount <= 0 && 'size-6' : 'min-h-11 min-w-11',
            triggerClassName
          )}
          data-heading-id={headingId}
          data-toc-tip={showPresence ? 'Chat room' : undefined}
          data-toc-tip-placement={showPresence ? tooltipPlacement : undefined}
          onClick={onChatClick}
          aria-label={chatAriaLabel}>
          {unreadCount > 0 ? (
            <UnreadBadge count={unreadCount} size="sm" variant="error" />
          ) : (
            <Icons.chatroom
              aria-hidden
              className={twMerge(
                TOC_CLASSES.chatIcon,
                showPresence && 'cursor-pointer',
                isActive && TOC_CLASSES.chatIconActive
              )}
              size={20}
            />
          )}
        </button>
      )}
      {/* In-flow, right of chat, right-anchored: fixed right edge as the stack grows.
          translate-x nudges it to the column's inner edge (visual only — chat/mobile flow intact). */}
      {showPresence && presentUsers.length > 0 && (
        <AvatarStack
          className="translate-x-3"
          maxDisplay={maxAvatars}
          size="sm"
          surface="well"
          users={presentUsers}
          showActivity
          anchor="right"
          tooltipPlacement="left"
        />
      )}
    </span>
  )
}
