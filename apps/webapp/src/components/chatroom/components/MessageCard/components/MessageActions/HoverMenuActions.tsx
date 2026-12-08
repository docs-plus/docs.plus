import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import {
  HoverMenuDropdown,
  useOptionalHoverMenuContext
} from '@components/chatroom/components/ChatList/MessageHoverMenu'
import { MessageActionMenuList } from '@components/chatroom/components/MessageCard/components/MessageActionMenuList'
import { useMessageActionMenuItems } from '@components/chatroom/components/MessageCard/hooks/useMessageActionMenuItems'
import { useMessageCardContext } from '@components/chatroom/components/MessageCard/MessageCardContext'
import type {
  HoverContextualActionId,
  HoverPrimaryActionId
} from '@components/chatroom/utils/messageActions'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'
import type { MouseEvent, ReactNode } from 'react'
import { useState } from 'react'

type HoverActionButtonProps = {
  label: string
  icon: ReactNode
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  ariaPressed?: boolean
  className?: string
}

const HoverActionButton = ({
  label,
  icon,
  onClick,
  disabled,
  ariaPressed,
  className
}: HoverActionButtonProps) => (
  <Button
    variant="ghost"
    size="xs"
    shape="square"
    disabled={disabled}
    aria-pressed={ariaPressed}
    className={twMerge(
      'rounded-field text-base-content/70 hover:text-base-content disabled:text-base-content/40 focus-visible:ring-primary size-7 min-h-7 min-w-7 border-0 p-0 duration-100 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-8 pointer-coarse:min-h-8 pointer-coarse:min-w-8 [&_svg]:stroke-[1.75]',
      className
    )}
    onClick={onClick}
    startIcon={icon}
    tooltip={label}
    aria-label={label}
    tooltipPlacement="top"
  />
)

type HoverBarActionId = HoverPrimaryActionId | HoverContextualActionId

const CLOSES_HOVER_ON_CLICK = new Set<HoverBarActionId>([
  'add-reaction',
  'reply',
  'edit',
  'view-in-doc'
])

export const HoverMenuActions = () => {
  const { message } = useMessageCardContext()
  const chatroomCtx = useOptionalChatroomContext()
  const hoverMenu = useOptionalHoverMenuContext()
  const [hoverSnapshot] = useState(() => ({
    nowMs: Date.now(),
    feedWidthPx: chatroomCtx?.feedRef.current?.clientWidth ?? null
  }))

  const { itemById, capabilities, hoverPlan, linkCopied, bookmarkLoading } =
    useMessageActionMenuItems(message, {
      includeReaction: true,
      hoverSnapshot
    })

  if (!hoverPlan.enabled) return null

  const renderAction = (id: HoverBarActionId) => {
    const item = itemById.get(id)
    if (!item) return null

    const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
      item.onClickFn(e)
      if (CLOSES_HOVER_ON_CLICK.has(id)) {
        hoverMenu?.setOpen(false)
      }
    }

    if (id === 'add-reaction') {
      return (
        <HoverActionButton
          key={id}
          label={item.title}
          icon={<Icons.emojiAdd size={16} aria-hidden />}
          onClick={handleClick}
        />
      )
    }

    if (id === 'reply') {
      return (
        <HoverActionButton
          key={id}
          label="Reply to message"
          icon={item.icon}
          onClick={handleClick}
        />
      )
    }

    if (id === 'bookmark') {
      const icon = bookmarkLoading ? (
        <span className="loading loading-spinner loading-xs" aria-hidden />
      ) : capabilities.isBookmarked ? (
        <Icons.bookmarkCheck size={16} aria-hidden />
      ) : (
        <Icons.bookmarkPlus size={16} aria-hidden />
      )
      return (
        <HoverActionButton
          key={id}
          label={item.title}
          icon={icon}
          disabled={bookmarkLoading}
          ariaPressed={capabilities.isBookmarked}
          className={
            capabilities.isBookmarked
              ? 'bg-primary/10 hover:bg-primary/15 text-[var(--primary-ink)] hover:text-[var(--primary-ink)]'
              : undefined
          }
          onClick={handleClick}
        />
      )
    }

    if (id === 'copy-link') {
      return (
        <HoverActionButton
          key={id}
          label={linkCopied ? 'Copied!' : item.title}
          icon={
            linkCopied ? <Icons.check size={16} className="text-success" aria-hidden /> : item.icon
          }
          className={
            linkCopied ? 'text-[var(--success-ink)] hover:text-[var(--success-ink)]' : undefined
          }
          onClick={handleClick}
        />
      )
    }

    return <HoverActionButton key={id} label={item.title} icon={item.icon} onClick={handleClick} />
  }

  const orderedBarIds: HoverBarActionId[] = [
    ...(hoverPlan.primaryActions.includes('add-reaction') ? (['add-reaction'] as const) : []),
    ...hoverPlan.contextualActions,
    ...(hoverPlan.primaryActions.includes('reply') ? (['reply'] as const) : [])
  ]

  return (
    <>
      {orderedBarIds.map(renderAction)}

      {hoverPlan.showOverflowMenu && (
        <HoverMenuDropdown
          tooltip="More actions"
          trigger={<Icons.moreVertical size={16} aria-hidden />}>
          <MessageActionMenuList message={message} only={hoverPlan.overflowIds} showReadStatus />
        </HoverMenuDropdown>
      )}
    </>
  )
}
