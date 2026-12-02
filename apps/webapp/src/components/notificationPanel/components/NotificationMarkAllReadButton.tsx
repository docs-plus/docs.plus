import Button from '@components/ui/Button'
import { twMerge } from '@utils/twMerge'
import { LuCheckCheck } from 'react-icons/lu'

export interface NotificationMarkAllReadButtonProps {
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  touchTarget?: boolean
}

export function NotificationMarkAllReadButton({
  onClick,
  disabled = false,
  loading = false,
  touchTarget = false
}: NotificationMarkAllReadButtonProps) {
  return (
    <Button
      variant="quiet"
      disabled={disabled}
      loading={loading}
      startIcon={<LuCheckCheck size={14} aria-hidden="true" />}
      className={twMerge('shrink-0', touchTarget && 'min-h-11 px-2')}
      onClick={onClick}>
      Mark all read
    </Button>
  )
}
