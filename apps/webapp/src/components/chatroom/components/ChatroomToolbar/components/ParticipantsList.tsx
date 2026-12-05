import { AvatarStack } from '@components/ui/AvatarStack'
import { usePresentUsers } from '@hooks/usePresentUsers'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useChatStore } from '@stores'
import { twMerge } from '@utils/twMerge'

type Props = {
  className?: string
}

/** Presence never waits on the feed, so the stack paints at once and has no loader. */
export const ParticipantsList = ({ className }: Props) => {
  const headingId = useChatStore((state) => state.chatRoom?.headingId ?? '')
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const resolvedChatWidth = useDesktopPadGeometry((g) => g.effectiveChatWidth)
  const presentUsers = usePresentUsers(headingId)

  if (!presentUsers.length) return null

  const maxDisplay =
    effectiveLayout === 'right' || effectiveLayout === 'full'
      ? resolvedChatWidth > 0 && resolvedChatWidth < 520
        ? 2
        : resolvedChatWidth > 0 && resolvedChatWidth < 780
          ? 3
          : 4
      : 4

  return (
    <div className={twMerge('flex items-center @max-[400px]/chat:hidden', className)}>
      <AvatarStack
        size="sm"
        maxDisplay={maxDisplay}
        users={presentUsers}
        showActivity
        tooltipPlacement="bottom"
      />
    </div>
  )
}
