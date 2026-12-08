import { UserReadStatus } from '@components/chatroom/components/MessageCard/components/common/UserReadStatus'
import {
  MESSAGE_MENU_ICON_SIZE,
  type MessageActionMenuItem,
  type MessageActionMenuItemId
} from '@components/chatroom/components/MessageCard/hooks/messageActionMenu'
import { useMessageActionMenuItems } from '@components/chatroom/components/MessageCard/hooks/useMessageActionMenuItems'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { useCloseAfterHold } from '@hooks/useCloseAfterHold'
import { Icons } from '@icons'
import { TMsgRow } from '@types'
import { twMerge } from '@utils/twMerge'
import { motion } from 'motion/react'
import { Fragment, type MouseEvent, useCallback, useRef } from 'react'

type Surface = 'contextMenu' | 'longPress'

type Props = {
  message: TMsgRow
  surface?: Surface
  onClose?: () => void
  includeReaction?: boolean
  isInteractive?: boolean
  /** Shows only these rows, in this order. */
  only?: MessageActionMenuItemId[]
  /** Render the trailing read-receipt row when applicable. */
  showReadStatus?: boolean
}

function ActionMenuRow({
  item,
  copied,
  className
}: {
  item: MessageActionMenuItem
  copied: boolean
  className?: string
}) {
  const isCopyLink = item.id === 'copy-link'
  const icon = isCopyLink ? (
    <span className={twMerge('swap', copied && 'swap-active')} aria-hidden>
      <Icons.check size={MESSAGE_MENU_ICON_SIZE} className="swap-on text-success" />
      <span className="swap-off inline-flex">{item.icon}</span>
    </span>
  ) : (
    item.icon
  )
  const title = isCopyLink ? (
    <span className={twMerge('swap align-top', copied && 'swap-active')} aria-hidden>
      <span className="swap-on">Copied!</span>
      <span className="swap-off">{item.title}</span>
    </span>
  ) : (
    item.title
  )

  return (
    <ContextMenuRow
      icon={icon}
      variant={item.variant}
      className={twMerge(
        item.className,
        isCopyLink && copied && 'text-[var(--success-ink)]',
        className
      )}>
      {title}
    </ContextMenuRow>
  )
}

export function MessageActionMenuList({
  message,
  surface = 'contextMenu',
  onClose,
  includeReaction = surface === 'contextMenu',
  isInteractive = true,
  only,
  showReadStatus = false
}: Props) {
  const { setIsOpen } = useContextMenuContext()
  const closeMenu = useCallback(() => {
    if (onClose) onClose()
    else setIsOpen(false)
  }, [onClose, setIsOpen])

  const { items, itemById, linkCopied } = useMessageActionMenuItems(message, { includeReaction })
  const isLongPress = surface === 'longPress'
  // A long press can end in a click where the finger lifts. Only a press that began on the
  // row runs it; Enter and Space send a click with `detail` 0.
  const pressedRowRef = useRef<string | null>(null)
  const { schedule, cancel } = useCloseAfterHold(closeMenu)

  const activate = (item: MessageActionMenuItem, e?: MouseEvent) => {
    const result = item.onClickFn(e)
    if (item.id === 'copy-link') {
      void Promise.resolve(result).then((ok) => {
        if (ok) schedule()
      })
      return
    }
    cancel()
    closeMenu()
  }

  const visibleRows = only
    ? only
        .map((id) => itemById.get(id))
        .filter((item): item is MessageActionMenuItem => Boolean(item?.display))
    : items

  return (
    <>
      {visibleRows.map((item, idx) => (
        <Fragment key={item.id}>
          {idx > 0 && item.group !== visibleRows[idx - 1].group && <ContextMenuDivider />}
          <MenuItem
            aria-label={item.id === 'copy-link' && linkCopied ? 'Copied!' : item.title}
            className={
              isLongPress
                ? twMerge('touch-manipulation select-none', !isInteractive && 'pointer-events-none')
                : undefined
            }
            onPointerDown={() => {
              pressedRowRef.current = item.id
            }}
            onClick={(e) => {
              if (!isInteractive) return
              if (isLongPress && e.detail > 0 && pressedRowRef.current !== item.id) return
              activate(item, e)
            }}>
            {isLongPress ? (
              <motion.span
                className="block"
                whileTap={{ scale: 0.98, transition: { duration: 0.1 } }}>
                {/* Full ink while the press is held; the row ignores taps until it ends. */}
                <ActionMenuRow item={item} copied={linkCopied} className="min-h-11" />
              </motion.span>
            ) : (
              <ActionMenuRow item={item} copied={linkCopied} />
            )}
          </MenuItem>
        </Fragment>
      ))}
      {showReadStatus && <UserReadStatus message={message} showDivider={visibleRows.length > 0} />}
    </>
  )
}
