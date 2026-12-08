import { UserReadStatus } from '@components/chatroom/components/MessageCard/components/common/UserReadStatus'
import ContextMenuItems from '@components/chatroom/components/MessageCard/components/MessageContextMenu/ContextMenuItems'
import { MessageCard } from '@components/chatroom/components/MessageCard/MessageCard'
import { useMessageCardContext } from '@components/chatroom/components/MessageCard/MessageCardContext'
import { HoverMenuDropdown } from '@components/ui/HoverMenu'
import { Icons } from '@icons'
import { useAuthStore, useStore } from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'

export const HoverMenuActions = () => {
  const { message } = useMessageCardContext()
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))

  return (
    <>
      {canComment && (
        <>
          <MessageCard.Actions.EmojiReaction />
          <MessageCard.Actions.Reply />
        </>
      )}

      <HoverMenuDropdown
        tooltip="More actions"
        trigger={<Icons.moreVertical size={18} className="text-base-content/70" />}>
        <ContextMenuItems
          message={message}
          only={[
            'copy-link',
            'download',
            'bookmark',
            'copy-to-doc',
            'reply-in-thread',
            'edit',
            'delete'
          ]}
        />
        <UserReadStatus message={message} />
      </HoverMenuDropdown>
    </>
  )
}
