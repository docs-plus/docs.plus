import { DropdownMenu } from '@components/ui/DropdownMenu'
import { Icons } from '@icons'

import AnchorToolbarButton from '../AnchorToolbarButton'
import { type ToolbarMenuRow, ToolbarMenuRows } from '../ToolbarMenuRows'

export const MoreFormattingMenu = ({
  groups,
  disabled,
  isActive,
  onElement
}: {
  groups: ToolbarMenuRow[][]
  disabled: boolean
  isActive: boolean
  onElement: (element: HTMLButtonElement | null) => void
}) => (
  <DropdownMenu
    placement="bottom-start"
    // At stage 4 in a table the rows are taller than a small window.
    className="line-icons scrollbar-custom max-h-[calc(100dvh-7rem)] min-w-58 scrollbar-thin overflow-y-auto overscroll-contain"
    disabled={disabled}
    trigger={({ ref, getProps }) => (
      <AnchorToolbarButton
        ref={ref}
        {...getProps()}
        onElement={onElement}
        data-testid="toolbar-more"
        disabled={disabled}
        isActive={isActive}
        tooltip="More formatting">
        <Icons.moreHorizontal size={16} />
      </AnchorToolbarButton>
    )}>
    <ToolbarMenuRows groups={groups} />
  </DropdownMenu>
)
