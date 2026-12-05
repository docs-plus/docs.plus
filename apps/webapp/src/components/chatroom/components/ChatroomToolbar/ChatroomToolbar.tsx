import { twMerge } from '@utils/twMerge'

import {
  BookmarksButton,
  Breadcrumb,
  CloseButton,
  LayoutSwitcher,
  MediaFilterToggle,
  NotificationToggle,
  ParticipantsList,
  PeekSectionButton,
  SectionEditorsBadge,
  ShareButton
} from './components'

type Props = {
  children: React.ReactNode
  className?: string
}

const ChatroomToolbar = ({ children, className }: Props) => {
  return (
    <div
      className={twMerge(
        'bg-base-100 border-base-300 relative z-40 flex w-full items-center gap-2 border-b px-3 py-1.5',
        className
      )}>
      {children}
    </div>
  )
}

export default ChatroomToolbar

ChatroomToolbar.BookmarksButton = BookmarksButton
ChatroomToolbar.Breadcrumb = Breadcrumb
ChatroomToolbar.ParticipantsList = ParticipantsList
ChatroomToolbar.PeekSectionButton = PeekSectionButton
ChatroomToolbar.SectionEditorsBadge = SectionEditorsBadge
ChatroomToolbar.LayoutSwitcher = LayoutSwitcher
ChatroomToolbar.ShareButton = ShareButton
ChatroomToolbar.NotificationToggle = NotificationToggle
ChatroomToolbar.CloseButton = CloseButton
ChatroomToolbar.MediaFilterToggle = MediaFilterToggle
