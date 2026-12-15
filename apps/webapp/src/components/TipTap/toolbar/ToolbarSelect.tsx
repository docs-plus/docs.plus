import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import type { Editor } from '@tiptap/core'
import { ariaKeyShortcuts, formatShortcut, type ShortcutChord } from '@utils/shortcuts'
import type { IconType } from 'react-icons'

import ToolbarButton from './ToolbarButton'

export interface ToolbarSelectItem {
  value: string
  /** Narrows `isActive` when two rows share one node name. */
  attrs?: Record<string, unknown>
  label: string
  /** Optional shortcut chord shown as a trailing `<kbd>` hint and exposed via `aria-keyshortcuts`. */
  shortcut?: ShortcutChord
  icon: IconType
  action: () => void
  /** Kebab-case, like every other toolbar id. `value` is a Tiptap node name. */
  testId: string
}

interface ToolbarSelectProps {
  editor: Editor
  items: ToolbarSelectItem[]
  /** Also the trigger's accessible name, which names the menu too. */
  tooltip: string
  fallbackIcon: IconType
  /** Specs select the trigger by this, never by its user-facing label. */
  testId: string
  disabled?: boolean
}

const ToolbarSelectItems = ({
  items,
  editor,
  disabled
}: {
  items: ToolbarSelectItem[]
  editor: Editor
  disabled?: boolean
}) => {
  const { setIsOpen } = useContextMenuContext()
  const platform = useShortcutPlatform()

  return items.map((item) => {
    const active = editor.isActive(item.value, item.attrs)
    const hint = item.shortcut ? formatShortcut(item.shortcut, platform) : undefined
    return (
      <MenuItem
        key={item.testId}
        role="menuitemradio"
        aria-checked={active}
        aria-keyshortcuts={item.shortcut ? ariaKeyShortcuts(item.shortcut, platform) : undefined}
        data-testid={item.testId}
        onClick={() => {
          if (disabled) return
          item.action()
          setIsOpen(false)
        }}>
        <ContextMenuRow
          icon={<item.icon size={16} className="stroke-currentColor fill-none" />}
          trailing={
            (hint || active) && (
              <span className="flex items-center gap-2">
                {hint && (
                  <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
                    {hint}
                  </kbd>
                )}
                {active && <Icons.check size={16} className="text-primary" aria-hidden />}
              </span>
            )
          }>
          {item.label}
        </ContextMenuRow>
      </MenuItem>
    )
  })
}

const ToolbarSelect = ({
  editor,
  items,
  tooltip,
  fallbackIcon: FallbackIcon,
  testId,
  disabled = false
}: ToolbarSelectProps) => {
  const activeItem = items.find((item) => editor.isActive(item.value, item.attrs))
  const TriggerIcon = activeItem?.icon ?? FallbackIcon

  return (
    <DropdownMenu
      placement="bottom-start"
      disabled={disabled}
      trigger={({ ref, getProps }) => (
        <ToolbarButton
          ref={ref}
          {...getProps()}
          disabled={disabled}
          isActive={!!activeItem}
          tooltip={tooltip}
          data-testid={testId}
          shape={null}
          className="gap-0.5 px-1.5">
          <TriggerIcon size={16} className="stroke-currentColor fill-none" />
          <Icons.chevronDown size={10} className="stroke-currentColor fill-none opacity-40" />
        </ToolbarButton>
      )}>
      <ToolbarSelectItems items={items} editor={editor} disabled={disabled} />
    </DropdownMenu>
  )
}

export default ToolbarSelect
