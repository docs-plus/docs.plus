import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { useAuthStore, useChatStore, useStore } from '@stores'
import { arriveAtHeading } from '@utils/arriveAtHeading'
import {
  canRoleComment,
  selectCallerUserId,
  selectCanComment,
  selectDocumentEffectiveRole
} from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'

import MsgComposer from '../MessageComposer/MessageComposer'
import { ChatroomComposerSkeleton } from '../skeleton'
import {
  ChannelInfoSurface,
  JoinBroadcastChannel,
  JoinDirectChannel,
  JoinGroupChannel
} from './components'

export interface ChannelComposerProps {
  children?: React.ReactNode
  className?: string
}

const ChannelComposerWrapper = ({ children, className }: ChannelComposerProps) => (
  <div className={twMerge('channel-composer w-full', className)}>{children}</div>
)

const AccessControl = () => {
  const { channelId, error, isChannelDataLoaded, isFeedReady, variant } = useChatroomContext()
  const user = useAuthStore((state) => state.profile)
  const callerUserId = useAuthStore(selectCallerUserId)
  const effectiveRole = useStore((state) =>
    selectDocumentEffectiveRole(state.settings, callerUserId)
  )
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const isViewOnly = !canRoleComment(effectiveRole)
  const joinPending = useStore((state) => state.settings.workspaceJoin === 'pending')
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const inspectorMode = useDesktopPadGeometry((g) => g.inspectorMode)
  const inspectorTab = useDesktopPadGeometry((g) => g.inspectorTab)
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const channelSettings = useChatStore(
    (state) => state.workspaceSettings.channels.get(channelId) ?? null
  )

  const resolveContent = (): React.ReactNode => {
    if (error) return null

    const skeleton = <ChatroomComposerSkeleton variant={variant} />
    if (!isChannelDataLoaded) return skeleton
    if (!canComment) {
      const sectionDetailsOpen =
        effectiveLayout === 'full' && inspectorMode !== 'closed' && inspectorTab === 'section'
      const showViewInDoc =
        variant === 'desktop' &&
        effectiveLayout === 'full' &&
        Boolean(headingId) &&
        !sectionDetailsOpen

      return isViewOnly ? (
        <ChannelInfoSurface
          icon={Icons.eye}
          message="You have view-only access to this document."
          action={
            showViewInDoc && headingId ? (
              <button
                type="button"
                onClick={() =>
                  headingChat.setLayout('reveal-document', {
                    focusMain: 'always',
                    afterReveal: () => arriveAtHeading(headingId)
                  })
                }
                className="ml-1 font-medium whitespace-nowrap text-[var(--primary-ink)] hover:underline">
                View in doc
              </button>
            ) : undefined
          }
        />
      ) : (
        <ChannelInfoSurface
          icon={Icons.alert}
          message="Commenting is unavailable while the document is disconnected."
        />
      )
    }
    // While the workspace join is pending, a Join surface waits for the feed. With no channel
    // row (#402), it waits for the join itself, because the join's retry may create the row
    // (useHeadingChannel). A failed join ends both waits.
    if (user && joinPending && (!isFeedReady || !channelId)) return skeleton

    // From here a Join surface paints at once. Only the live field waits for the feed.
    const composer = isFeedReady ? <MsgComposer.ComposerLayout /> : skeleton

    // A visitor still gets the field, so Enter opens sign-in. For a signed-in user, a row
    // still missing after the retry is final, so the composer ends.
    if (!channelId) return user ? null : composer

    const { isUserChannelMember, isUserChannelOwner, isUserChannelAdmin, channelInfo } =
      channelSettings ?? {}

    if (!channelInfo || !user) return composer

    switch (channelInfo.type) {
      case 'DIRECT':
        return isUserChannelMember ? composer : <JoinDirectChannel />

      case 'BROADCAST':
        if (isUserChannelOwner || isUserChannelAdmin) return composer
        return isUserChannelMember ? <JoinBroadcastChannel /> : <JoinGroupChannel />

      case 'ARCHIVE':
        return null

      case 'GROUP':
      case 'PUBLIC':
      default:
        return isUserChannelMember ? composer : <JoinGroupChannel />
    }
  }

  const content = resolveContent()
  if (!content) return null
  if (variant !== 'desktop') return <>{content}</>

  return (
    <div className="w-full px-3 pb-3 group-data-[chat-layout=full]/chat:px-6 group-data-[chat-layout=full]/chat:pb-4">
      {content}
    </div>
  )
}

const ChannelComposer = ({ children, className }: ChannelComposerProps) => (
  <ChannelComposerWrapper className={className}>
    {children ?? <AccessControl />}
  </ChannelComposerWrapper>
)

export default ChannelComposer
