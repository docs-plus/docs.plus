import Button from '@components/ui/Button'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectPresenceOthers } from '@services/workspacePresenceSync'
import { selectDocumentId, useAuthStore, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import { selectCallerUserId, selectCanComment } from '@utils/documentAccessPolicy'
import { useMemo } from 'react'

/**
 * Virtuoso `EmptyPlaceholder` slot: shown only when the list has zero items.
 * Hero-free, optically centered (`my-auto`), never repeats the breadcrumb title or
 * parent path, and hides `Open section` when `Channel details` is already open.
 */
export const MessagesEmptyState = () => {
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const headingPath = useChatStore((state) => state.chatRoom.headingPath)
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const inspectorMode = useDesktopPadGeometry((g) => g.inspectorMode)
  const workspaceId = useStore(selectDocumentId)
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const profileId = useAuthStore((state) => state.profile?.id ?? null)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const hasOtherPeers = useStore((state) =>
    state.usersPresence
      ? selectPresenceOthers(state.usersPresence.values(), profileId).length > 0
      : false
  )

  const isWorkspaceChat = Boolean(headingId && headingId === workspaceId)
  const isFullChat = !isMobile && effectiveLayout === 'full'
  const showOpenSection =
    isFullChat && !isWorkspaceChat && headingPath.length > 0 && inspectorMode === 'closed'

  const chatRoomUrl = useMemo(() => {
    if (!headingId) return ''
    return padUrl.link({ kind: 'chat', linkId: headingId })
  }, [headingId])

  const { copy } = useCopyToClipboard({
    successMessage: 'Channel link copied',
    errorMessage: 'Failed to copy URL'
  })

  const handleMentionSomeone = () => {
    const composer = useChatStore.getState().chatRoom.editorInstance
    if (!composer || composer.isDestroyed) return
    composer.chain().focus().insertContent('@').run()
  }

  const handleInviteCollaborators = () => {
    if (chatRoomUrl) copy(chatRoomUrl)
  }

  return (
    <div className="flex min-h-full w-full flex-col px-6 py-6">
      <div className="mx-auto my-auto flex w-full max-w-[26rem] flex-col items-center gap-2.5 text-center">
        <div
          aria-hidden="true"
          className="bg-base-200/70 text-base-content/45 flex size-10 items-center justify-center rounded-full">
          <Icons.chatroom size={18} />
        </div>
        <p className="text-base-content text-sm font-medium">No messages yet</p>
        <p className="text-base-content/60 text-xs leading-relaxed">
          {!canComment
            ? 'Messages in this channel will appear here.'
            : isWorkspaceChat
              ? 'Start a document-wide conversation.'
              : 'Start the conversation for this section.'}
        </p>

        {headingId && (
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {canComment && (
              <Button
                variant="quiet"
                size="sm"
                onClick={hasOtherPeers ? handleMentionSomeone : handleInviteCollaborators}
                className="bg-base-200 hover:bg-base-300 text-base-content/80 rounded-field text-xs font-medium">
                {hasOtherPeers ? '@ Mention someone' : 'Invite collaborators'}
              </Button>
            )}
            <Button
              variant="quiet"
              size="sm"
              startIcon={Icons.link}
              iconSize={13}
              disabled={!chatRoomUrl}
              onClick={() => {
                if (chatRoomUrl) copy(chatRoomUrl)
              }}
              className="bg-base-200 hover:bg-base-300 text-base-content/80 rounded-field text-xs font-medium">
              Copy link
            </Button>
            {showOpenSection && (
              <Button
                variant="quiet"
                size="sm"
                data-full-chat-only="true"
                onClick={() =>
                  headingChat.setLayout('reveal-document', {
                    focusMain: 'always',
                    afterReveal: () => arriveAtHeading(headingId)
                  })
                }
                className="bg-base-200 hover:bg-base-300 text-base-content/80 rounded-field text-xs font-medium">
                Open section
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
