import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { EmptyState } from '@components/ui/EmptyState'
import { Icons } from '@icons'
import {
  selectDockedHeadingId,
  selectDocumentId,
  useAuthStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'

/** Virtuoso `EmptyPlaceholder` slot: shown when the channel has zero messages. */
export const MessagesEmptyState = () => {
  const ctx = useOptionalChatroomContext()
  const storeHeadingId = useChatWindowsStore(selectDockedHeadingId)
  const workspaceId = useStore(selectDocumentId)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))

  const headingId = ctx?.headingId || storeHeadingId
  const isWorkspaceChat = Boolean(headingId && headingId === workspaceId)

  const body = !canComment
    ? 'Messages in this channel will appear here.'
    : isWorkspaceChat
      ? 'Start the conversation for this document.'
      : 'Start the conversation for this section.'

  return (
    <div className="flex min-h-full w-full items-center justify-center">
      <EmptyState icon={Icons.chatroom} title="No messages yet." body={body} />
    </div>
  )
}
