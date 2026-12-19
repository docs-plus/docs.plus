import type { ContextMenuRowVariant } from '@components/ui/ContextMenu'
import type { MouseEvent, ReactNode } from 'react'

export type MessageActionMenuItemId =
  | 'reply'
  | 'add-reaction'
  | 'copy-link'
  | 'download'
  | 'view-in-doc'
  | 'bookmark'
  | 'copy-to-doc'
  | 'reply-in-thread'
  | 'edit'
  | 'delete'
  | 'remove-from-chat'

/** Every message menu, the long press included, draws 16px icons. */
export const MESSAGE_MENU_ICON_SIZE = 16

export type MessageActionMenuGroup = 'primary' | 'secondary' | 'owner'

export type MessageActionMenuItem = {
  id: MessageActionMenuItemId
  title: string
  icon: ReactNode
  onClickFn: (e?: MouseEvent) => void | Promise<void | boolean>
  display: boolean
  group: MessageActionMenuGroup
  variant?: ContextMenuRowVariant
  className?: string
}
