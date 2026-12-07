import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { Icons } from '@icons'
import { useAuthStore, useChatStore, useStore } from '@stores'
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
  const channelSettings = useChatStore(
    (state) => state.workspaceSettings.channels.get(channelId) ?? null
  )

  if (error) return null

  const skeleton = <ChatroomComposerSkeleton variant={variant} />
  if (!isChannelDataLoaded) return skeleton
  if (!canComment) {
    return isViewOnly ? (
      <ChannelInfoSurface icon={Icons.eye} message="You have view-only access to this document." />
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

const ChannelComposer = ({ children, className }: ChannelComposerProps) => (
  <ChannelComposerWrapper className={className}>
    {children ?? <AccessControl />}
  </ChannelComposerWrapper>
)

export default ChannelComposer
