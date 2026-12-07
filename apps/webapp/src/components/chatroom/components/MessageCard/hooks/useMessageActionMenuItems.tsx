import { DeleteMessageConfirmationDialog } from '@components/chatroom/components/MessageCard/components/common/DeleteMessageConfirmationDialog'
import { useBookmarkMessageHandler } from '@components/chatroom/components/MessageCard/hooks/useBookmarkMessageHandler'
import { useCopyMessageLinkHandler } from '@components/chatroom/components/MessageCard/hooks/useCopyMessageLinkHandler'
import { useCopyMessageToDocHandler } from '@components/chatroom/components/MessageCard/hooks/useCopyMessageToDocHandler'
import { useDownloadMessageMediaHandler } from '@components/chatroom/components/MessageCard/hooks/useDownloadMessageMediaHandler'
import { useEditMessageHandler } from '@components/chatroom/components/MessageCard/hooks/useEditMessageHandler'
import { usePinMessageHandler } from '@components/chatroom/components/MessageCard/hooks/usePinMessageHandler'
import { useReplyInMessageHandler } from '@components/chatroom/components/MessageCard/hooks/useReplyInMessageHandler'
import { useReplyInThreadHandler } from '@components/chatroom/components/MessageCard/hooks/useReplyInThreadHandler'
import { parseMessageMedias } from '@components/chatroom/utils/messageMediaPaths'
import { isMessageBookmarked } from '@components/chatroom/utils/messagePresentation'
import { openMessageReactionAt } from '@components/chatroom/utils/messageReaction'
import { Icons } from '@icons'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import { TMsgRow } from '@types'
import {
  selectCallerUserId,
  selectCanComment,
  selectDocumentEditingLocked
} from '@utils/documentAccessPolicy'
import { hasMetadataProperty } from '@utils/metadata'
import { openReportMail } from '@utils/reportContent'
import { useMemo } from 'react'

import { MESSAGE_MENU_ICON_SIZE, type MessageActionMenuItem } from './messageActionMenu'

type Options = {
  includeReaction?: boolean
}

export const useMessageActionMenuItems = (
  message: TMsgRow,
  { includeReaction = false }: Options = {}
) => {
  const openDialog = useStore((s) => s.openDialog)
  const profile = useAuthStore((state) => state.profile)
  const callerUserId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const workspaceId = useStore(selectDocumentId)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const headingPathLength = useChatStore((state) => state.chatRoom.headingPath.length)
  // Hide Copy to doc when the open room is the document-level channel or its heading was removed.
  const canCopyToDoc =
    !editingLocked && Boolean(headingId) && headingId !== workspaceId && headingPathLength > 0
  const { replyInMessageHandler } = useReplyInMessageHandler()
  const { copyMessageToDocHandler } = useCopyMessageToDocHandler()
  const { bookmarkMessageHandler } = useBookmarkMessageHandler()
  const { replyInThreadHandler } = useReplyInThreadHandler()
  const { editMessageHandler } = useEditMessageHandler()
  const { pinMessageHandler } = usePinMessageHandler()
  const { copyMessageLinkHandler, copied: linkCopied, getMessageUrl } = useCopyMessageLinkHandler()
  const { downloadMessageMediaHandler } = useDownloadMessageMediaHandler()

  const isOwner = Boolean(callerUserId && message.user_id === callerUserId)
  const isPinned = hasMetadataProperty(message.metadata, 'pinned')
  const isBookmarked = isMessageBookmarked(message)
  const attachmentCount = parseMessageMedias(message.medias).length

  const items = useMemo(() => {
    const list: MessageActionMenuItem[] = [
      {
        id: 'reply',
        title: 'Reply',
        icon: <Icons.reply size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => replyInMessageHandler(message),
        display: canComment
      }
    ]

    if (includeReaction) {
      list.push({
        id: 'add-reaction',
        title: 'Add reaction',
        icon: <Icons.emoji size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: (e?: React.MouseEvent) => {
          if (!e?.target) return
          openMessageReactionAt(message, (e.target as HTMLElement).getBoundingClientRect())
        },
        display: canComment
      })
    }

    list.push({
      id: 'copy-link',
      title: 'Copy link',
      icon: <Icons.link size={MESSAGE_MENU_ICON_SIZE} />,
      onClickFn: () => copyMessageLinkHandler(message),
      display: true
    })

    if (attachmentCount > 0) {
      list.push({
        id: 'download',
        title: attachmentCount > 1 ? `Download all (${attachmentCount})` : 'Download',
        icon: <Icons.download size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => downloadMessageMediaHandler(message),
        display: true
      })
    }

    list.push(
      {
        id: 'bookmark',
        title: isBookmarked ? 'Remove bookmark' : 'Bookmark',
        icon: isBookmarked ? (
          <Icons.bookmarkMinus size={MESSAGE_MENU_ICON_SIZE} />
        ) : (
          <Icons.bookmarkPlus size={MESSAGE_MENU_ICON_SIZE} />
        ),
        onClickFn: () => bookmarkMessageHandler(message),
        display: Boolean(profile),
        separatorBefore: true
      },
      {
        id: 'copy-to-doc',
        title: 'Copy to doc',
        icon: <Icons.fileOpen size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => copyMessageToDocHandler(message),
        display: canCopyToDoc
      },
      {
        id: 'reply-in-thread',
        title: 'Reply in thread',
        icon: <Icons.thread size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => replyInThreadHandler(message),
        display: !editingLocked
      },
      {
        id: 'pin',
        title: isPinned ? 'Unpin' : 'Pin',
        icon: isPinned ? (
          <Icons.pinOff size={MESSAGE_MENU_ICON_SIZE} />
        ) : (
          <Icons.pin size={MESSAGE_MENU_ICON_SIZE} />
        ),
        onClickFn: () => pinMessageHandler(message),
        display: false
      },
      {
        id: 'edit',
        title: 'Edit',
        icon: <Icons.edit size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => editMessageHandler(message),
        display: canComment && isOwner,
        separatorBefore: true
      },
      {
        id: 'delete',
        title: 'Delete',
        icon: <Icons.trash size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => {
          openDialog(<DeleteMessageConfirmationDialog message={message} />, { size: 'sm' })
        },
        display: canComment && isOwner,
        variant: 'danger'
      },
      {
        // Hidden from the message menu. Document report in Settings stays the route.
        id: 'report',
        title: 'Report',
        icon: <Icons.alert size={MESSAGE_MENU_ICON_SIZE} />,
        onClickFn: () => openReportMail('message', getMessageUrl(message)),
        display: false,
        separatorBefore: true
      }
    )

    return list
  }, [
    attachmentCount,
    bookmarkMessageHandler,
    canComment,
    canCopyToDoc,
    copyMessageLinkHandler,
    copyMessageToDocHandler,
    downloadMessageMediaHandler,
    editMessageHandler,
    editingLocked,
    getMessageUrl,
    includeReaction,
    isBookmarked,
    isOwner,
    isPinned,
    pinMessageHandler,
    profile,
    message,
    openDialog,
    replyInMessageHandler,
    replyInThreadHandler
  ])

  return { items, linkCopied }
}
