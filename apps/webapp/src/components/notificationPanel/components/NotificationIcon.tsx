import { Tooltip } from '@components/ui/Tooltip'
import { Icons } from '@icons'
import { isKnownNotificationType, type KnownNotificationType } from '@services/notifications'
import type { ComponentType } from 'react'

type IconComponent = ComponentType<{
  size?: number
  className?: string
  'aria-hidden'?: boolean
}>

const NOTIFICATION_ICON_MAP: Record<KnownNotificationType, { Icon: IconComponent; label: string }> =
  {
    mention: { Icon: Icons.mention, label: 'Mention' },
    message: { Icon: Icons.thread, label: 'Message' },
    reply: { Icon: Icons.reply, label: 'Reply' },
    reaction: { Icon: Icons.emoji, label: 'Reaction' },
    thread_message: { Icon: Icons.messagesSquare, label: 'Thread message' },
    channel_event: { Icon: Icons.megaphone, label: 'Channel event' },
    direct_message: { Icon: Icons.mail, label: 'Direct message' },
    invitation: { Icon: Icons.share, label: 'Invitation' },
    access_request: { Icon: Icons.userPlus, label: 'Access request' },
    content_change: { Icon: Icons.pencil, label: 'Document change' },
    system_alert: { Icon: Icons.alert, label: 'System alert' }
  }

const NotificationIcon = ({ type, size = 16 }: { type: string; size?: number }) => {
  if (!isKnownNotificationType(type)) return null
  const { Icon, label } = NOTIFICATION_ICON_MAP[type]

  // The Tooltip shows on hover only, so the span carries the type name for assistive tech.
  return (
    <Tooltip title={label} placement="right">
      <span role="img" aria-label={label}>
        <Icon size={size} className="text-base-content/60" aria-hidden />
      </span>
    </Tooltip>
  )
}

export default NotificationIcon
