import * as toast from '@components/toast'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { Icons } from '@icons'
import { channelUnread, useChannelUnread } from '@services/channelUnread'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { armCompareSection, useAuthStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { copyLinkToClipboard } from '@utils/clipboard'
import { selectCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'
import type { ReactNode } from 'react'

import { canDeleteSection, tocActions } from './hooks'
import { useTocSurface } from './TocSurfaceContext'

interface TocContextMenuProps {
  headingId: string | null
  isOpen: boolean
  isWorkspaceRoot?: boolean
  hasChildren?: boolean
}

interface MenuEntry {
  title: string
  icon: ReactNode
  onClick: () => void
}

function MarkAsReadMenuItem({ headingId, onClose }: { headingId: string; onClose: () => void }) {
  const { unreadCount } = useChannelUnread({ headingId })
  if (unreadCount <= 0) return null
  return (
    <MenuItem
      onClick={() => {
        void channelUnread.markAsRead(headingId)
        onClose()
      }}>
      <ContextMenuRow icon={<Icons.checkDouble size={16} />}>Mark as read</ContextMenuRow>
    </MenuItem>
  )
}

function TocContextMenuBody({
  headingId,
  isOpen,
  isWorkspaceRoot = false,
  hasChildren = true
}: Omit<TocContextMenuProps, 'headingId'> & { headingId: string }) {
  const { setIsOpen } = useContextMenuContext()
  const { isFullChat, onToggle } = useTocSurface()
  const editor = useStore((s) => s.settings.editor.instance)
  const profileId = useAuthStore(selectCallerUserId)
  const locked = useStore((s) => selectDocumentEditingLocked(s.settings, profileId))
  const closeMenu = () => setIsOpen(false)

  // Omit "Fold section" when an open heading has 0 body blocks; always keep "Unfold section".
  const canFold = !isOpen || !editor || editor.isDestroyed || editor.can().toggleFold(headingId)

  const foldItem: MenuEntry = {
    title: isOpen ? 'Fold section' : 'Unfold section',
    icon: isOpen ? <Icons.foldVertical size={16} /> : <Icons.unfoldVertical size={16} />,
    onClick: () => onToggle(headingId)
  }

  const showChangesItem: MenuEntry = {
    title: 'Show changes',
    icon: <Icons.history size={16} />,
    onClick: () =>
      void armCompareSection({
        tocId: headingId,
        ...(isFullChat ? { returnToHeadingChat: true } : {})
      })
  }

  const copyChatLink = async () => {
    const success = await copyLinkToClipboard(padUrl.link({ kind: 'chat', linkId: headingId }))
    if (success) toast.Success('Chat link copied')
    else toast.Error('Failed to copy link')
  }

  const items: MenuEntry[] = isFullChat
    ? [
        {
          title: 'View in document',
          icon: <Icons.fileOpen size={16} />,
          onClick: () =>
            headingChat.setLayout('reveal-document', {
              focusMain: 'always',
              afterReveal: () => {
                if (isWorkspaceRoot) tocActions.navigateToDocTitle({ openChat: false })
                else arriveAtHeading(headingId)
              }
            })
        },
        {
          title: 'Copy chat link',
          icon: <Icons.link size={16} />,
          onClick: () => void copyChatLink()
        },
        ...(!isWorkspaceRoot && hasChildren && canFold ? [foldItem] : []),
        ...(profileId && !isWorkspaceRoot ? [showChangesItem] : [])
      ]
    : [
        {
          title: 'Chat room',
          icon: <Icons.chatroom size={16} />,
          onClick: () =>
            headingChat.open({ kind: 'heading', headingId, toggle: true, scrollToHeading: true })
        },
        ...(canFold ? [foldItem] : []),
        {
          title: 'Focus section',
          icon: <Icons.crosshair size={16} />,
          onClick: () => tocActions.focusSection(headingId)
        },
        {
          title: 'Copy link',
          icon: <Icons.link size={16} />,
          onClick: () => void tocActions.copyLink(headingId)
        },
        ...(profileId ? [showChangesItem] : [])
      ]

  const canDelete = !isFullChat && !locked && canDeleteSection(editor, headingId)

  return (
    <>
      {isFullChat && profileId && <MarkAsReadMenuItem headingId={headingId} onClose={closeMenu} />}

      {items.map((item) => (
        <MenuItem
          key={item.title}
          onClick={() => {
            item.onClick()
            closeMenu()
          }}>
          <ContextMenuRow icon={item.icon}>{item.title}</ContextMenuRow>
        </MenuItem>
      ))}

      {canDelete && (
        <>
          <ContextMenuDivider />

          <MenuItem
            onClick={() => {
              tocActions.deleteSection(headingId)
              closeMenu()
            }}>
            <ContextMenuRow icon={<Icons.trash size={16} />} variant="danger">
              Delete section
            </ContextMenuRow>
          </MenuItem>
        </>
      )}
    </>
  )
}

export function TocContextMenu(props: TocContextMenuProps) {
  if (!props.headingId) return null
  return <TocContextMenuBody {...props} headingId={props.headingId} />
}
