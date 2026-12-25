import { DropdownMenu } from '@components/ui/DropdownMenu'
import { MenuArrow } from '@components/ui/MenuArrow'
import { twMerge } from '@utils/twMerge'
import type { IconType } from 'react-icons'

import AnchorToolbarButton from './AnchorToolbarButton'
import { type ToolbarMenuRow, ToolbarMenuRows } from './ToolbarMenuRows'

interface ToolbarSelectProps {
  groups: ToolbarMenuRow[][]
  /** Also the trigger's accessible name, which names the menu too. */
  tooltip: string
  /** The trigger glyph while no radio row is checked. */
  icon: IconType
  /** Makes a text button. It drops the tooltip, which would only repeat the text. */
  text?: string
  /** Specs select the trigger by this, never by its user-facing label. */
  testId: string
  disabled?: boolean
  /** Merged onto the panel, such as its width. */
  className?: string
  onElement?: (element: HTMLButtonElement | null) => void
}

const ToolbarSelect = ({
  groups,
  tooltip,
  icon,
  text,
  testId,
  disabled = false,
  className,
  onElement
}: ToolbarSelectProps) => {
  const activeRow = groups.flat().find((row) => row.role === 'menuitemradio' && row.checked)
  const TriggerIcon = activeRow?.icon ?? icon

  return (
    <DropdownMenu
      placement="bottom-start"
      className={twMerge('line-icons', className)}
      disabled={disabled}
      trigger={({ ref, getProps }) => (
        <AnchorToolbarButton
          ref={ref}
          {...getProps()}
          onElement={onElement}
          disabled={disabled}
          isActive={!!activeRow}
          tooltip={text ? undefined : tooltip}
          aria-label={tooltip}
          data-testid={testId}
          shape={null}
          className={text ? 'text-meta gap-1 px-2 font-medium' : 'gap-1 px-1.5'}>
          <TriggerIcon size={16} className="stroke-currentColor fill-none" />
          {text && <span>{text}</span>}
          <MenuArrow />
        </AnchorToolbarButton>
      )}>
      <ToolbarMenuRows groups={groups} />
    </DropdownMenu>
  )
}

export default ToolbarSelect
