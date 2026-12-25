import { ContextMenuDivider, ContextMenuRow, MenuItem } from '@components/ui/ContextMenu'
import { DropdownMenu, DropdownSubmenu, useDropdownMenuClose } from '@components/ui/DropdownMenu'
import { MenuArrow } from '@components/ui/MenuArrow'
import { Tooltip } from '@components/ui/Tooltip'
import { useMergeRefs } from '@floating-ui/react'
import { useHeaderCollapsed } from '@hooks/useHeaderCollapsed'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { ariaKeyShortcuts, formatShortcut } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import React, { Fragment, useState } from 'react'

import type { DocumentActionItem } from '../documentActions'
import { useDocumentActions } from '../hooks/useDocumentActions'

const ICON_SIZE = 16

function DocumentTitleMenuItems() {
  const closeMenu = useDropdownMenuClose()
  const platform = useShortcutPlatform()
  const headerCollapsed = useHeaderCollapsed()
  const { actions } = useDocumentActions({
    surface: 'titleMenu',
    isMobile: false,
    headerCollapsed
  })

  const renderTrailing = (action: DocumentActionItem) => {
    if (action.checked) {
      return <Icons.check size={ICON_SIZE} className="text-primary" aria-hidden />
    }
    if (action.shortcut) {
      return (
        <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
          {formatShortcut(action.shortcut, platform)}
        </kbd>
      )
    }
    if (action.hint) {
      return (
        <span aria-hidden="true" className="text-base-content/60 font-mono text-xs">
          {action.hint}
        </span>
      )
    }
    return undefined
  }

  const renderAction = (action: DocumentActionItem) => {
    const Icon = action.icon
    const iconEl = (
      <Icon
        size={ICON_SIZE}
        aria-hidden
        className={
          action.id === 'favorite' && action.checked ? 'text-accent fill-accent' : undefined
        }
      />
    )

    if (action.children?.length) {
      return (
        <DropdownSubmenu
          key={action.id}
          label={action.label}
          icon={iconEl}
          disabled={action.disabled}
          className="line-icons">
          {action.children.map((child) => {
            const ChildIcon = child.icon
            return (
              <MenuItem
                key={child.id}
                disabled={child.disabled}
                onClick={() => {
                  closeMenu()
                  child.run?.()
                }}>
                <ContextMenuRow
                  icon={<ChildIcon size={ICON_SIZE} aria-hidden />}
                  disabled={child.disabled}
                  trailing={renderTrailing(child)}>
                  {child.label}
                </ContextMenuRow>
              </MenuItem>
            )
          })}
        </DropdownSubmenu>
      )
    }

    const isCheckbox = action.checked !== undefined
    return (
      <MenuItem
        key={action.id}
        role={isCheckbox ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={isCheckbox ? action.checked : undefined}
        aria-keyshortcuts={
          action.shortcut ? ariaKeyShortcuts(action.shortcut, platform) : undefined
        }
        disabled={action.disabled}
        onClick={() => {
          closeMenu()
          action.run?.()
        }}>
        <ContextMenuRow
          icon={iconEl}
          variant={action.variant}
          disabled={action.disabled}
          trailing={renderTrailing(action)}>
          {action.label}
        </ContextMenuRow>
      </MenuItem>
    )
  }

  return (
    <>
      {actions.map((action, index) => {
        const previous = actions[index - 1]
        const showDivider = previous != null && previous.group !== action.group
        return (
          <Fragment key={action.id}>
            {showDivider && <ContextMenuDivider />}
            {renderAction(action)}
          </Fragment>
        )
      })}
    </>
  )
}

const TitleMenuButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    onElement?: (element: HTMLButtonElement | null) => void
  }
>(({ onElement, ...props }, ref) => (
  <button
    {...props}
    ref={useMergeRefs([ref, onElement])}
    type="button"
    data-testid="document-title-menu-trigger"
    aria-label="Document actions"
  />
))
TitleMenuButton.displayName = 'TitleMenuButton'

/**
 * Desktop `Title ▾` document menu mounted beside `DocTitle` in `PadTitle`.
 * Shares its action list with `CommandJump` via `buildDocumentActions()`.
 */
export function DocumentTitleMenu({
  className,
  onElement
}: {
  className?: string
  /** Hands the trigger out, so the header can return focus to it. */
  onElement?: (element: HTMLButtonElement | null) => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <DropdownMenu
      placement="bottom-start"
      onOpenChange={setOpen}
      className="line-icons min-w-[14rem]"
      trigger={({ ref, getProps }) => (
        <Tooltip title="Document actions" placement="bottom" open={open ? false : undefined}>
          <TitleMenuButton
            ref={ref}
            onElement={onElement}
            {...getProps()}
            className={twMerge(
              'hover:bg-base-200 rounded-field focus-visible:ring-primary inline-flex size-8 shrink-0 cursor-pointer items-center justify-center transition-colors focus-visible:ring-2 focus-visible:outline-none',
              open && 'bg-base-200',
              className
            )}>
            <MenuArrow
              className={twMerge('transition-transform duration-150', open && 'rotate-180')}
            />
          </TitleMenuButton>
        </Tooltip>
      )}>
      <DocumentTitleMenuItems />
    </DropdownMenu>
  )
}

export default DocumentTitleMenu
