import { Avatar, type AvatarProps } from '@components/ui/Avatar'
import Button from '@components/ui/Button'

/** The header's way into Settings. It holds its slot until the profile lands. */
export function ProfileButton({
  user,
  onClick
}: {
  user: AvatarProps['face']
  onClick: () => void
}) {
  if (!user) return <div className="skeleton size-8 shrink-0 rounded-full" aria-hidden />
  return (
    <Button
      variant="ghost"
      shape="circle"
      size="sm"
      className="border-0 p-0"
      onClick={onClick}
      aria-label="Profile"
      tooltip="Profile"
      tooltipPlacement="bottom">
      <Avatar face={user} clickable={false} size="sm" className="pointer-events-none" />
    </Button>
  )
}
