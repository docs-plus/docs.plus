import { MessageActionMenuList } from '@components/chatroom/components/MessageCard/components/MessageActionMenuList'
import { MessageCard } from '@components/chatroom/components/MessageCard/MessageCard'
import { useMessageCardContext } from '@components/chatroom/components/MessageCard/MessageCardContext'
import { isMessageActionable } from '@components/chatroom/utils/messageActions'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Icons } from '@icons'
import type { TGroupedMsgRow } from '@types'
import { memo, useCallback } from 'react'

import { MessageHoverMenu } from './MessageHoverMenu'
import { MessageViaAiBadge } from './MessageViaAiBadge'

type Props = {
  index: number
  grouped: TGroupedMsgRow
}

function DesktopMessageFooter({ compact, message }: { compact: boolean; message: TGroupedMsgRow }) {
  const indicators = (
    <MessageCard.Footer.Indicators>
      <MessageCard.Footer.Indicators.ReplyCount />
      <MessageCard.Footer.Indicators.EditedBadge />
      {compact ? <MessageViaAiBadge message={message} /> : null}
    </MessageCard.Footer.Indicators>
  )
  const reactions = (
    <>
      <MessageCard.Footer.Reactions.AddReactionButton />
      <MessageCard.Footer.Reactions.ReactionList />
    </>
  )

  if (compact) {
    return (
      <MessageCard.Footer>
        <MessageCard.Footer.Reactions>
          {reactions}
          <div className="mt-auto ml-auto flex justify-end">{indicators}</div>
        </MessageCard.Footer.Reactions>
      </MessageCard.Footer>
    )
  }

  return (
    <MessageCard.Footer>
      {indicators}
      <MessageCard.Footer.Reactions>{reactions}</MessageCard.Footer.Reactions>
    </MessageCard.Footer>
  )
}

function TouchDesktopActionTrigger({ message }: { message: TGroupedMsgRow }) {
  const { cardRef } = useMessageCardContext()
  const handleOpenChange = useCallback(
    (open: boolean) => {
      const card = cardRef.current
      if (!card) return
      if (open) card.dataset.menuOpen = 'context'
      else if (card.dataset.menuOpen === 'context') delete card.dataset.menuOpen
    },
    [cardRef]
  )

  return (
    <div className="ml-auto hidden shrink-0 [@media(hover:none)]:inline-flex">
      <DropdownMenu
        placement="bottom-end"
        className="z-[60]"
        onOpenChange={handleOpenChange}
        trigger={({ ref, getProps }) => (
          <button
            ref={ref}
            type="button"
            aria-label="Message actions"
            className="btn btn-ghost btn-xs btn-square text-base-content/60 hover:text-base-content size-7 min-h-7 min-w-7"
            {...getProps()}>
            <Icons.moreHorizontal size={16} aria-hidden />
          </button>
        )}>
        <MessageActionMenuList message={message} showReadStatus />
      </DropdownMenu>
    </div>
  )
}

export const DesktopMessageBody = memo(({ index, grouped }: Props) => {
  const compact = !grouped.isGroupStart
  const isActionDisabled = !isMessageActionable(grouped)
  return (
    <MessageCard index={index} message={grouped}>
      <MessageHoverMenu
        className="block w-full min-w-0"
        disabled={isActionDisabled}
        menu={<MessageCard.Actions.HoverMenu />}>
        <div className="flex w-full items-start gap-2">
          <div className="relative flex w-10 shrink-0 flex-col items-center">
            {!compact ? (
              <MessageCard.Header.UserAvatar />
            ) : (
              <MessageCard.Header className="chat-header pt-0.5">
                <MessageCard.Header.Timestamp />
              </MessageCard.Header>
            )}
          </div>
          <div data-feed-column className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center">
              {!compact && (
                <MessageCard.Header className="flex min-w-0 flex-1 items-center">
                  <MessageCard.Header.Username className="text-sm" />
                  <MessageCard.Header.Timestamp className="ml-1" />
                  <MessageViaAiBadge message={grouped} className="ml-1.5" />
                </MessageCard.Header>
              )}
              {/* Touch-desktop fallback (Windows/ChromeOS 2-in-1): invisible on hover-capable mice. */}
              {!isActionDisabled && <TouchDesktopActionTrigger message={grouped} />}
            </div>
            <div className="!mt-0 flex w-full flex-col overflow-hidden text-[15px] font-normal antialiased">
              <MessageCard.Content>
                <MessageCard.Content.ReplyReference />
                <MessageCard.Content.CommentReference />
              </MessageCard.Content>
              <MessageCard.Header.BookmarkIndicator />
              <MessageCard.Content>
                <MessageCard.Content.MessageBody />
              </MessageCard.Content>
              <MessageCard.FailedRow />
              <DesktopMessageFooter compact={compact} message={grouped} />
            </div>
          </div>
        </div>
      </MessageHoverMenu>
    </MessageCard>
  )
})

DesktopMessageBody.displayName = 'DesktopMessageBody'
