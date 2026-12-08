import CloseButton from '@components/ui/CloseButton'
import { usePopoverLabel } from '@components/ui/Popover'
import { type ReactNode, useId } from 'react'

type PanelPopoverHeaderProps = {
  title: string
  onClose: () => void
  leading?: ReactNode
  actions?: ReactNode
}

export function PanelPopoverHeader({ title, onClose, leading, actions }: PanelPopoverHeaderProps) {
  const headingId = useId()
  usePopoverLabel(headingId)

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {leading ? <div className="shrink-0">{leading}</div> : null}
        <h2
          id={headingId}
          className="text-base-content min-w-0 flex-1 truncate text-base font-semibold">
          {title}
        </h2>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {actions}
        <CloseButton onClick={onClose} size="sm" />
      </div>
    </div>
  )
}
