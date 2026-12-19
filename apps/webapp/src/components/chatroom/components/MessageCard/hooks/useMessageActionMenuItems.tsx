import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { DeleteMessageConfirmationDialog } from '@components/chatroom/components/MessageCard/components/common/DeleteMessageConfirmationDialog'
import { useBookmarkMessageHandler } from '@components/chatroom/components/MessageCard/hooks/useBookmarkMessageHandler'
import { useCopyMessageLinkHandler } from '@components/chatroom/components/MessageCard/hooks/useCopyMessageLinkHandler'
import { useCopyMessageToDocHandler } from '@components/chatroom/components/MessageCard/hooks/useCopyMessageToDocHandler'
import { useDownloadMessageMediaHandler } from '@components/chatroom/components/MessageCard/hooks/useDownloadMessageMediaHandler'
import { useReplyInThreadHandler } from '@components/chatroom/components/MessageCard/hooks/useReplyInThreadHandler'
import { usePeerReadSeq } from '@components/chatroom/hooks'
import { beginEditMessage, beginReplyToMessage } from '@components/chatroom/utils/composerMemory'
import { findHeadingSection } from '@components/chatroom/utils/headingSection'
import {
  type MessageCapabilities,
  type MessageHoverPlan,
  resolveMessageActions
} from '@components/chatroom/utils/messageActions'
import { openMessageReactionAt } from '@components/chatroom/utils/messageReaction'
import * as toast from '@components/toast'
import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'
import {
  banDocumentChatUser,
  documentPeopleKey,
  refuseOfflineShareMutation
} from '@hooks/useDocumentPeople'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import {
  DOCKED_WINDOW_ID,
  selectDocumentId,
  selectWindowById,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { QueryClientContext } from '@tanstack/react-query'
import { TMsgRow } from '@types'
import { resolveDisplayName } from '@utils/avatarFace'
import {
  canManageDocumentAccess,
  resolveGeneralAccess,
  selectCallerUserId,
  selectCanComment,
  selectDocumentEditingLocked,
  selectDocumentEffectiveRole
} from '@utils/documentAccessPolicy'
import { scrollToCommentAnchor } from '@utils/scrollToCommentAnchor'
import { useContext, useMemo } from 'react'

import {
  MESSAGE_MENU_ICON_SIZE,
  type MessageActionMenuItem,
  type MessageActionMenuItemId
} from './messageActionMenu'

type Options = {
  includeReaction?: boolean
  hoverSnapshot?: { nowMs: number; feedWidthPx: number | null }
}

type UseMessageActionMenuItemsResult = {
  items: MessageActionMenuItem[]
  itemById: Map<MessageActionMenuItemId, MessageActionMenuItem>
  capabilities: MessageCapabilities
  hoverPlan: MessageHoverPlan
  linkCopied: boolean
  bookmarkLoading: boolean
}

export const useMessageActionMenuItems = (
  message: TMsgRow,
  { includeReaction = false, hoverSnapshot }: Options = {}
): UseMessageActionMenuItemsResult => {
  const chatroomCtx = useOptionalChatroomContext()
  const queryClient = useContext(QueryClientContext)
  const openDialog = useStore((s) => s.openDialog)
  const profile = useAuthStore((state) => state.profile)
  const callerUserId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const effectiveRole = useStore((state) =>
    selectDocumentEffectiveRole(state.settings, callerUserId)
  )
  const documentOwnerId = useStore((state) => state.settings.metadata?.ownerId)
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const canModerate = Boolean(documentOwnerId) && canManageDocumentAccess(effectiveRole)
  const workspaceId = useStore(selectDocumentId)
  const windowId = chatroomCtx?.windowId ?? DOCKED_WINDOW_ID
  const editor = useStore((state) => state.settings.editor.instance)
  const windowHeadingId = useChatWindowsStore((s) => selectWindowById(s, windowId)?.headingId)
  const windowHeadingPathLength = useChatWindowsStore(
    (s) => selectWindowById(s, windowId)?.headingPath.length ?? 0
  )
  const isFullChat = useDesktopPadGeometry((g) => g.effectiveLayout === 'full')

  const channelId = chatroomCtx?.channelId ?? message.channel_id
  const channelSettings = useChatStore((state) =>
    channelId ? (state.workspaceSettings.channels.get(channelId) ?? null) : null
  )
  const peerReadSeq = usePeerReadSeq(channelId)

  const headingId = chatroomCtx?.headingId || windowHeadingId
  const isFloatingSurface = chatroomCtx?.surface === 'floating'
  const hasLiveHeading = isFloatingSurface
    ? Boolean(
        headingId &&
        editor &&
        !editor.isDestroyed &&
        findHeadingSection(editor.state.doc, headingId)
      )
    : windowHeadingPathLength > 0

  // Hide Copy to doc when the room is Workspace chat or its heading was removed.
  const canCopyToDoc =
    !editingLocked && Boolean(headingId) && headingId !== workspaceId && hasLiveHeading
  const isSignedIn = Boolean(profile)
  const isChannelMember = channelSettings
    ? Boolean(channelSettings.isUserChannelMember)
    : isSignedIn

  const { copyMessageToDocHandler } = useCopyMessageToDocHandler()
  const { bookmarkMessageHandler, bookmarkLoading } = useBookmarkMessageHandler()
  const { replyInThreadHandler } = useReplyInThreadHandler()
  const { copyMessageLinkHandler, copied: linkCopied } = useCopyMessageLinkHandler()
  const { downloadMessageMediaHandler } = useDownloadMessageMediaHandler()

  const resolved = useMemo(
    () =>
      resolveMessageActions(
        message,
        {
          userId: callerUserId,
          isChannelMember,
          canComment,
          editingLocked,
          canModerate,
          documentOwnerId,
          generalAccess
        },
        {
          surface: chatroomCtx?.surface ?? 'docked',
          feedWidthPx: hoverSnapshot?.feedWidthPx ?? null,
          isFullChat,
          canCopyToDoc,
          peerReadSeq,
          nowMs: hoverSnapshot?.nowMs ?? 0
        },
        { includeReaction }
      ),
    [
      callerUserId,
      canComment,
      canCopyToDoc,
      canModerate,
      chatroomCtx?.surface,
      documentOwnerId,
      editingLocked,
      generalAccess,
      hoverSnapshot?.feedWidthPx,
      hoverSnapshot?.nowMs,
      includeReaction,
      isChannelMember,
      isFullChat,
      message,
      peerReadSeq
    ]
  )

  const { capabilities, menuIds, hoverPlan } = resolved

  const { items, itemById } = useMemo(() => {
    const visibleIds = new Set<MessageActionMenuItemId>(menuIds)
    const catalog = new Map<MessageActionMenuItemId, MessageActionMenuItem>([
      [
        'reply',
        {
          id: 'reply',
          title: 'Reply',
          icon: <Icons.reply size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => {
            beginReplyToMessage(message, chatroomCtx?.windowId)
          },
          display: visibleIds.has('reply'),
          group: 'primary'
        }
      ],
      [
        'add-reaction',
        {
          id: 'add-reaction',
          title: 'Add reaction',
          icon: <Icons.emoji size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: (e) => {
            const target = e?.currentTarget ?? e?.target
            if (!(target instanceof Element)) return
            openMessageReactionAt(message, target.getBoundingClientRect())
          },
          display: visibleIds.has('add-reaction'),
          group: 'primary'
        }
      ],
      [
        'copy-link',
        {
          id: 'copy-link',
          title: 'Copy link',
          icon: <Icons.link size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => copyMessageLinkHandler(message),
          display: visibleIds.has('copy-link'),
          group: 'primary'
        }
      ],
      [
        'download',
        {
          id: 'download',
          title:
            capabilities.attachmentCount > 1
              ? `Download all (${capabilities.attachmentCount})`
              : 'Download',
          icon: <Icons.download size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => downloadMessageMediaHandler(message),
          display: visibleIds.has('download'),
          group: 'primary'
        }
      ],
      [
        'bookmark',
        {
          id: 'bookmark',
          title: capabilities.isBookmarked ? 'Remove bookmark' : 'Bookmark',
          icon: capabilities.isBookmarked ? (
            <Icons.bookmarkMinus size={MESSAGE_MENU_ICON_SIZE} aria-hidden />
          ) : (
            <Icons.bookmarkPlus size={MESSAGE_MENU_ICON_SIZE} aria-hidden />
          ),
          onClickFn: () => bookmarkMessageHandler(message),
          display: visibleIds.has('bookmark'),
          group: 'secondary'
        }
      ],
      [
        'copy-to-doc',
        {
          id: 'copy-to-doc',
          title: 'Copy to doc',
          icon: <Icons.fileOpen size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => copyMessageToDocHandler(message),
          display: visibleIds.has('copy-to-doc'),
          group: 'secondary'
        }
      ],
      [
        'reply-in-thread',
        {
          id: 'reply-in-thread',
          title: 'Reply in thread',
          icon: <Icons.thread size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => replyInThreadHandler(message),
          display: visibleIds.has('reply-in-thread'),
          group: 'secondary'
        }
      ],
      [
        'edit',
        {
          id: 'edit',
          title: 'Edit',
          icon: <Icons.edit size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => {
            beginEditMessage(message)
          },
          display: visibleIds.has('edit'),
          group: 'owner'
        }
      ],
      [
        'delete',
        {
          id: 'delete',
          title: capabilities.canModerateDelete ? 'Delete message' : 'Delete',
          icon: <Icons.trash size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => {
            openDialog(<DeleteMessageConfirmationDialog message={message} />, { size: 'sm' })
          },
          display: visibleIds.has('delete'),
          group: 'owner',
          variant: 'danger'
        }
      ],
      [
        'remove-from-chat',
        {
          id: 'remove-from-chat',
          title: 'Remove from chat',
          icon: <Icons.userX size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
          onClickFn: () => {
            if (!workspaceId || !message.user_id || refuseOfflineShareMutation()) return
            const targetUserId = message.user_id
            const targetName = resolveDisplayName(message.user_details) ?? 'this person'
            openConfirmDialog({
              title: 'Remove from chat?',
              body: (
                <>
                  Remove <bdi>{targetName}</bdi> from this document’s chat? They can still read the
                  document, but they won’t be able to post messages or react until restored.
                </>
              ),
              confirmLabel: 'Remove from chat',
              tone: 'danger',
              waitForConfirm: true,
              onConfirm: async () => {
                try {
                  await banDocumentChatUser(workspaceId, targetUserId)
                  if (queryClient) {
                    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(workspaceId) })
                  }
                  toast.Success('Removed from chat')
                } catch (error) {
                  toast.Error(
                    error instanceof Error ? error.message : 'Couldn’t remove user from chat'
                  )
                  throw error
                }
              }
            })
          },
          display: visibleIds.has('remove-from-chat'),
          group: 'owner',
          variant: 'danger'
        }
      ]
    ])

    if (capabilities.commentAnchor) {
      const anchor = capabilities.commentAnchor
      catalog.set('view-in-doc', {
        id: 'view-in-doc',
        title: 'View in doc',
        icon: <Icons.fileText size={MESSAGE_MENU_ICON_SIZE} aria-hidden />,
        onClickFn: () => {
          headingChat.setLayout('reveal-document', {
            focusMain: 'from-full',
            afterReveal: () => scrollToCommentAnchor(anchor)
          })
        },
        display: false,
        group: 'secondary'
      })
    }

    const ordered = menuIds
      .map((id) => catalog.get(id))
      .filter((item): item is MessageActionMenuItem => Boolean(item))

    return { items: ordered, itemById: catalog }
  }, [
    bookmarkMessageHandler,
    capabilities,
    chatroomCtx?.windowId,
    copyMessageLinkHandler,
    copyMessageToDocHandler,
    downloadMessageMediaHandler,
    menuIds,
    message,
    openDialog,
    queryClient,
    replyInThreadHandler,
    workspaceId
  ])

  return { items, itemById, capabilities, hoverPlan, linkCopied, bookmarkLoading }
}
