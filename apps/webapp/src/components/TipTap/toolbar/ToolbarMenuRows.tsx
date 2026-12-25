import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import {
  ariaKeyShortcuts,
  formatShortcut,
  resolveShortcutChords,
  type ShortcutBinding
} from '@utils/shortcuts'
import { Fragment } from 'react'
import type { IconType } from 'react-icons'

export interface ToolbarMenuRow {
  testId?: string
  label: string
  icon: IconType
  shortcut?: ShortcutBinding
  role: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio'
  checked?: boolean
  /** A function runs only while the menu is open, for checks too costly for each keystroke. */
  disabled?: boolean | (() => boolean)
  danger?: boolean
  action: () => void
}

export const isRowDisabled = ({ disabled }: ToolbarMenuRow) =>
  typeof disabled === 'function' ? disabled() : disabled

/** The rows of every toolbar menu. A divider separates two groups. */
export const ToolbarMenuRows = ({ groups }: { groups: ToolbarMenuRow[][] }) => {
  const { setIsOpen } = useContextMenuContext()
  const platform = useShortcutPlatform()

  return groups.map((rows, index) => (
    <Fragment key={rows[0].label}>
      {index > 0 && <ContextMenuDivider />}
      {rows.map((row) => {
        // The first chord only: "Ctrl+\ or Ctrl+Space" does not fit the panel.
        const hint = row.shortcut
          ? formatShortcut(resolveShortcutChords(row.shortcut, platform)[0], platform)
          : undefined
        const disabled = isRowDisabled(row)
        return (
          <MenuItem
            key={row.label}
            role={row.role}
            aria-checked={row.role === 'menuitem' ? undefined : Boolean(row.checked)}
            aria-keyshortcuts={row.shortcut && ariaKeyShortcuts(row.shortcut, platform)}
            data-testid={row.testId}
            disabled={disabled}
            onClick={() => {
              setIsOpen(false)
              row.action()
            }}>
            <ContextMenuRow
              variant={row.danger ? 'danger' : 'default'}
              disabled={disabled}
              icon={<row.icon size={16} className="stroke-currentColor fill-none" />}
              trailing={
                (hint || row.checked) && (
                  <span className="flex items-center gap-2">
                    {hint && (
                      <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
                        {hint}
                      </kbd>
                    )}
                    {row.checked && <Icons.check size={16} className="text-primary" aria-hidden />}
                  </span>
                )
              }>
              {row.label}
            </ContextMenuRow>
          </MenuItem>
        )
      })}
    </Fragment>
  ))
}
