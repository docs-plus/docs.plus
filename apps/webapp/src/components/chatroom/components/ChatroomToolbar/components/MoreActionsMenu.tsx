import * as toast from '@components/toast'
import Button from '@components/ui/Button'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { desktopPadGeometryActions, useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectDockedHeadingId, useChatWindowsStore } from '@stores'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { NotificationLevelPanel, NotificationMenuRow } from './NotificationToggle'

const CLOSE_ALL_UNDO_DURATION_MS = 5200

type Props = {
  canJumpToSection: boolean
  foldNotifications?: boolean
}

type ActionRowProps = {
  icon: ReactNode
  label: string
  disabled?: boolean
  trailing?: ReactNode
  testId?: string
  onSelect: () => void
}

const ActionRow = ({ icon, label, disabled, trailing, testId, onSelect }: ActionRowProps) => {
  const { setIsOpen } = useContextMenuContext()

  return (
    <MenuItem
      disabled={disabled}
      data-testid={testId}
      onClick={() => {
        if (disabled) return
        setIsOpen(false)
        onSelect()
      }}>
      <ContextMenuRow icon={icon} disabled={disabled} trailing={trailing}>
        {label}
      </ContextMenuRow>
    </MenuItem>
  )
}

/** `⋮` overflow menu for layout switching, section jump, folded notifications, and close-all undo. */
export const MoreActionsMenu = ({ canJumpToSection, foldNotifications = false }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)
  const isDetailsOpen = useDesktopPadGeometry((g) => g.inspectorOpen)
  const headingId = useChatWindowsStore(selectDockedHeadingId)
  const [menuOpen, setMenuOpen] = useState(false)
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false)

  useEffect(() => {
    if (!foldNotifications && notifPopoverOpen) {
      setNotifPopoverOpen(false)
    }
  }, [foldNotifications, notifPopoverOpen])

  const isFull = effectiveLayout === 'full'
  const isRight = effectiveLayout === 'right'

  const chatRoomUrl = useMemo(() => {
    if (!headingId) return ''
    return padUrl.link({ kind: 'chat', linkId: headingId })
  }, [headingId])

  const { copy } = useCopyToClipboard({
    successMessage: 'Channel link copied',
    errorMessage: 'Failed to copy URL'
  })

  const handleJumpToSection = () => {
    if (!headingId) return
    if (isFull) {
      headingChat.setLayout('reveal-document', {
        focusMain: 'always',
        afterReveal: () => arriveAtHeading(headingId)
      })
      return
    }
    arriveAtHeading(headingId)
  }

  const handleCloseAllChats = () => {
    const result = headingChat.closeAllWithUndo()
    if (!result) return

    toast.Info('Closed chats', {
      id: 'close-all-chats-undo',
      duration: CLOSE_ALL_UNDO_DURATION_MS,
      actionLabel: 'Undo',
      onAction: result.undo
    })
  }

  return (
    <div className="relative inline-flex">
      <DropdownMenu
        placement="bottom-end"
        onOpenChange={setMenuOpen}
        className="min-w-52"
        trigger={({ ref, getProps }) => (
          <Button
            ref={ref}
            variant="ghost"
            shape="square"
            size="sm"
            startIcon={Icons.moreVertical}
            iconSize={16}
            tooltip={menuOpen || notifPopoverOpen ? undefined : 'More actions'}
            data-testid="chat-more-actions"
            {...getProps({
              'aria-label': 'More actions',
              'aria-expanded': menuOpen
            })}
            className={twMerge(
              'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary rounded-field size-8 min-h-8 min-w-8 p-0 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]',
              menuOpen && 'bg-primary/15 hover:bg-primary/20 text-[var(--primary-ink)]'
            )}
          />
        )}>
        <ActionRow
          icon={<Icons.floatingWindow size={16} aria-hidden />}
          label="Pop out as floating chat"
          testId="chat-layout-pop-out"
          onSelect={() => headingChat.popOutToFloating(headingId)}
        />
        {isFull ? (
          <>
            <ActionRow
              icon={<Icons.panelRight size={16} aria-hidden />}
              label="Dock to side"
              disabled={!canDockRight}
              testId="chat-layout-dock-right"
              onSelect={() => headingChat.setLayout('right')}
            />
            <ActionRow
              icon={<Icons.panelBottom size={16} aria-hidden />}
              label="Dock to bottom"
              testId="chat-layout-dock-bottom"
              onSelect={() => headingChat.setLayout('bottom')}
            />
            <ContextMenuDivider />
            <ActionRow
              icon={<Icons.panelRight size={16} aria-hidden />}
              label={isDetailsOpen ? 'Hide channel details' : 'Show channel details'}
              trailing={
                isDetailsOpen ? (
                  <Icons.check size={15} className="text-[var(--primary-ink)]" aria-hidden />
                ) : undefined
              }
              onSelect={() => desktopPadGeometryActions.toggleInspector()}
            />
            {canJumpToSection && (
              <ActionRow
                icon={<Icons.fileText size={16} aria-hidden />}
                label="Jump to section"
                onSelect={handleJumpToSection}
              />
            )}
            <ContextMenuDivider />
            <ActionRow
              icon={<Icons.close size={16} aria-hidden />}
              label="Close all chats"
              testId="chat-close-all"
              onSelect={handleCloseAllChats}
            />
          </>
        ) : (
          <>
            <ActionRow
              icon={
                isRight ? (
                  <Icons.panelBottom size={16} aria-hidden />
                ) : (
                  <Icons.panelRight size={16} aria-hidden />
                )
              }
              label={isRight ? 'Move to bottom' : 'Move to side'}
              disabled={!isRight && !canDockRight}
              testId="chat-layout-flip"
              onSelect={() => headingChat.setLayout(isRight ? 'bottom' : 'right')}
            />
            {(foldNotifications || chatRoomUrl || canJumpToSection) && <ContextMenuDivider />}
            {foldNotifications && (
              <NotificationMenuRow onSelect={() => setNotifPopoverOpen(true)} />
            )}
            {chatRoomUrl && (
              <ActionRow
                icon={<Icons.link size={16} aria-hidden />}
                label="Copy link"
                onSelect={() => {
                  void copy(chatRoomUrl)
                }}
              />
            )}
            {canJumpToSection && (
              <ActionRow
                icon={<Icons.fileText size={16} aria-hidden />}
                label="Jump to section"
                onSelect={handleJumpToSection}
              />
            )}
          </>
        )}
      </DropdownMenu>
      {foldNotifications && (
        <Popover
          placement="bottom-end"
          open={notifPopoverOpen}
          onOpenChange={(open) => {
            if (!open) setNotifPopoverOpen(false)
          }}>
          <PopoverTrigger asChild>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
          </PopoverTrigger>
          <PopoverContent
            aria-label="Heading chat notification level"
            className={twMerge(popoverPanelClassName, 'w-72 max-w-[calc(100vw-1rem)] p-1.5')}>
            <NotificationLevelPanel onDone={() => setNotifPopoverOpen(false)} />
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
