import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { isMessage } from '@components/chatroom/types/chat-items'
import { isMessageActionable } from '@components/chatroom/utils/messageActions'
import { ContextMenu } from '@components/ui/ContextMenu'
import { TMsgRow } from '@types'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useRef, useState } from 'react'

import { MessageActionMenuList } from '../MessageCard/components/MessageActionMenuList'

type Props = {
  children: React.ReactNode
  className?: string
}

const clearFeedMenuHighlight = (root: HTMLElement | null) => {
  root?.querySelectorAll<HTMLElement>('.msg_card[data-menu-open="context"]').forEach((card) => {
    delete card.dataset.menuOpen
  })
}

/** Desktop right-click menu over the Virtuoso feed; the row comes from Virtuoso's own data. */
export const ChatListContextMenu = ({ children, className }: Props) => {
  const { variant, listRef } = useChatroomContext()
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const [message, setMessage] = useState<TMsgRow | null>(null)

  const handleBeforeShow = useCallback(
    (target: Element): Element | null => {
      const messageCard = target.closest('.msg_card')
      if (!messageCard) return null

      const messageId = messageCard.getAttribute('data-msg-id')
      if (!messageId) return null

      // Virtuoso owns the active window; map over it without modifying items to avoid re-renders.
      let foundRow: TMsgRow | null = null
      listRef.current?.data.map((item) => {
        if (!foundRow && isMessage(item) && item.row.id === messageId) {
          foundRow = item.row as unknown as TMsgRow
        }
        return item
      })
      if (!foundRow || !isMessageActionable(foundRow)) return null

      setMessage(foundRow)
      clearFeedMenuHighlight(contextMenuRef.current)
      messageCard.setAttribute('data-menu-open', 'context')
      return messageCard
    },
    [listRef]
  )

  const handleContextMenuClose = useCallback(() => {
    clearFeedMenuHighlight(contextMenuRef.current)
    setMessage(null)
  }, [])

  if (variant === 'mobile') return <>{children}</>

  return (
    <div className={twMerge('flex min-h-0 w-full flex-1 flex-col', className)} ref={contextMenuRef}>
      <ContextMenu
        aria-label="Message options"
        parentRef={contextMenuRef}
        onBeforeShow={handleBeforeShow}
        onClose={handleContextMenuClose}>
        {message && <MessageActionMenuList message={message} showReadStatus />}
      </ContextMenu>
      {children}
    </div>
  )
}
