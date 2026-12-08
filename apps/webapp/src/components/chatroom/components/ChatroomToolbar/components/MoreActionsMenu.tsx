import { indicatorDotClassName } from '@components/TipTap/toolbar/indicatorDot'
import * as toast from '@components/toast'
import Button from '@components/ui/Button'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectInProgressBookmarkCount, useChatStore, useFloatingWindowsStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useMemo, useState } from 'react'

const CLOSE_ALL_UNDO_DURATION_MS = 5200

type Props = {
  isDetailsOpen?: boolean
  onToggleDetails?: () => void
  canJumpToSection: boolean
  suppressTooltip: boolean
  onOpenBookmarks?: () => void
  foldedNotificationRow?: ReactNode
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

/**
 * `⋮` overflow menu aligned `bottom-end` inside the left actions capsule.
 * - Full Chat: `Dock to side`, `Dock to bottom` | `Show/Hide channel details` (when wired),
 *   `Bookmarks` (signed-in), `Jump to section` | `Close all chats` (with clickable 5.2s Undo toast
 *   preserving IndexedDB drafts).
 * - Right/Bottom Dock: `Move to bottom/side` | `Bookmarks` (signed-in), folded `Notifications`
 *   (<=400px coarse docks only), `Copy link`, `Jump to section`.
 */
export const MoreActionsMenu = ({
  isDetailsOpen = false,
  onToggleDetails,
  canJumpToSection,
  suppressTooltip,
  onOpenBookmarks,
  foldedNotificationRow
}: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)
  const [menuOpen, setMenuOpen] = useState(false)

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
    const snapshotHeadingId = headingId
    const snapshotLayout = effectiveLayout === 'closed' ? 'preferred' : effectiveLayout
    const snapshotParkedTray = useFloatingWindowsStore.getState().parkedTray?.map((w) => ({ ...w }))

    headingChat.close('interactive')

    if (!snapshotHeadingId) return

    // Drafts live in IndexedDB (`messageComposerDB`) and are preserved across close.
    toast.Info('Closed chats', {
      id: 'close-all-chats-undo',
      duration: CLOSE_ALL_UNDO_DURATION_MS,
      actionLabel: 'Undo',
      onAction: () => {
        if (snapshotParkedTray && snapshotParkedTray.length > 0) {
          useFloatingWindowsStore.setState({ parkedTray: snapshotParkedTray })
        }
        headingChat.open({
          kind: 'heading',
          headingId: snapshotHeadingId,
          layout: snapshotLayout,
          syncUrl: 'replace'
        })
      }
    })
  }

  const bookmarkDot =
    inProgressBookmarks > 0 ? (
      <span
        data-testid="chat-bookmarks-in-progress-indicator"
        className={twMerge(indicatorDotClassName('ring-base-100'), 'static')}
        aria-hidden
      />
    ) : undefined

  return (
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
          tooltip={menuOpen || suppressTooltip ? undefined : 'More actions'}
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
      {isFull ? (
        <>
          <ActionRow
            icon={<Icons.chatroom size={16} aria-hidden />}
            label="Pop out as floating chat"
            testId="chat-layout-pop-out"
            onSelect={() => headingChat.popOutToFloating(headingId)}
          />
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
          {(onToggleDetails || onOpenBookmarks || canJumpToSection) && <ContextMenuDivider />}
          {onToggleDetails && (
            <ActionRow
              icon={<Icons.panelRight size={16} aria-hidden />}
              label={isDetailsOpen ? 'Hide channel details' : 'Show channel details'}
              trailing={
                isDetailsOpen ? (
                  <Icons.check size={15} className="text-[var(--primary-ink)]" aria-hidden />
                ) : undefined
              }
              onSelect={onToggleDetails}
            />
          )}
          {onOpenBookmarks && (
            <ActionRow
              icon={<Icons.bookmark size={16} aria-hidden />}
              label="Bookmarks"
              trailing={bookmarkDot}
              onSelect={onOpenBookmarks}
            />
          )}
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
            icon={<Icons.chatroom size={16} aria-hidden />}
            label="Pop out as floating chat"
            testId="chat-layout-pop-out"
            onSelect={() => headingChat.popOutToFloating(headingId)}
          />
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
          {(onOpenBookmarks || foldedNotificationRow || chatRoomUrl || canJumpToSection) && (
            <ContextMenuDivider />
          )}
          {onOpenBookmarks && (
            <ActionRow
              icon={<Icons.bookmark size={16} aria-hidden />}
              label="Bookmarks"
              trailing={bookmarkDot}
              onSelect={onOpenBookmarks}
            />
          )}
          {foldedNotificationRow}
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
  )
}
