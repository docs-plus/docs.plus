import { padUrl } from '@services/padUrl'
import { useChatStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useEffect, useRef } from 'react'

import { ChatroomProvider } from './ChatroomContext'
import ChannelComposer from './components/ChannelComposer/ChannelComposer'
import { ChatroomPaneLayout } from './components/Chatroom/layouts/ChatroomPaneLayout'
import { ChatroomPanelLayout } from './components/Chatroom/layouts/ChatroomPanelLayout'
import ChatroomToolbar from './components/ChatroomToolbar/ChatroomToolbar'
import MessageFeed from './components/MessageFeed/MessageFeed'
import { useHeadingChannel } from './hooks/useHeadingChannel'
import { ChatroomProps } from './types/chatroom.types'

const ChatRoom = ({
  variant = 'desktop',
  className,
  children,
  deepLinkMessageId = null
}: ChatroomProps) => {
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const channelId = useChatStore((state) => state.chatRoom.channelId)
  const storeMsgId = useChatStore((state) => state.chatRoom.fetchMsgsFromId) ?? null
  const resolveError = useHeadingChannel()
  const isFirstOpenRef = useRef(true)
  const animateEntry = isFirstOpenRef.current

  useEffect(() => {
    isFirstOpenRef.current = !headingId
  }, [headingId])

  if (!headingId) return null

  // Every opener, a cold-load shared link included, puts `fetchMsgsFromId` in the store.
  // The URL id covers a reopen while `?msg_id=` is still in the address. It is
  // room-matched, so a stale id never anchors a different room. A prop wins.
  const urlMsgId = padUrl.messageFor({ headingId, channelId }) ?? null
  const effectiveDeepLink = deepLinkMessageId ?? storeMsgId ?? urlMsgId

  return (
    <div className={twMerge('chatroom', `chatroom--${variant}`, className)}>
      {/* Provider wraps the layout: the pane header, a sibling of {children}, reads the
          context. Keyed by the heading and its resolve state, it remounts when the row resolves,
          even when the row id equals the heading id. So no hook holds a value from the
          unresolved state. */}
      <ChatroomProvider
        channelId={channelId ?? ''}
        resolveError={resolveError}
        variant={variant}
        deepLinkMessageId={effectiveDeepLink}
        key={`${headingId}:${channelId}`}>
        {variant === 'desktop' ? (
          <ChatroomPanelLayout animateEntry={animateEntry}>{children}</ChatroomPanelLayout>
        ) : (
          <ChatroomPaneLayout>{children}</ChatroomPaneLayout>
        )}
      </ChatroomProvider>
    </div>
  )
}

export default ChatRoom

ChatRoom.Toolbar = ChatroomToolbar
ChatRoom.ChannelComposer = ChannelComposer
ChatRoom.MessageFeed = MessageFeed
