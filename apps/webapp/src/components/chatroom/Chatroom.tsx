import { padUrl } from '@services/padUrl'
import { DOCKED_WINDOW_ID, selectDockedWindow, useChatWindowsStore } from '@stores'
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
  const docked = useChatWindowsStore(selectDockedWindow)
  const headingId = docked?.headingId
  const channelId = docked?.channelId
  const storeMsgId = docked?.fetchMsgsFromId ?? null
  const resolveError = useHeadingChannel({
    windowId: DOCKED_WINDOW_ID,
    headingId,
    channelId,
    documentId: docked?.documentId
  })
  const isFirstOpenRef = useRef(true)
  const animateEntry = isFirstOpenRef.current

  useEffect(() => {
    isFirstOpenRef.current = !headingId
  }, [headingId])

  if (!headingId) return null

  // Every opener, a cold-load shared link included, puts `fetchMsgsFromId` in the window state.
  // The URL id covers a reopen while `?msg_id=` is still in the address. It is
  // room-matched, so a stale id never anchors a different room. A prop wins.
  const urlMsgId = padUrl.messageFor({ headingId, channelId }) ?? null
  const effectiveDeepLink = deepLinkMessageId ?? storeMsgId ?? urlMsgId

  return (
    <div className={twMerge('chatroom', `chatroom--${variant}`, className)}>
      {/* Provider wraps the layout: the pane header, a sibling of {children}, reads the
          context. Keyed by the window, heading, and resolve state (`undefined` | `null` | id),
          it remounts when the row resolves, even when the row id equals the heading id. So no
          hook holds a value from the unresolved state. */}
      <ChatroomProvider
        windowId={DOCKED_WINDOW_ID}
        headingId={headingId}
        channelId={channelId ?? ''}
        channelMissing={channelId === null}
        fetchMsgsFromId={storeMsgId}
        surface={variant === 'mobile' ? 'mobile' : 'docked'}
        resolveError={resolveError}
        variant={variant}
        deepLinkMessageId={effectiveDeepLink}
        key={`${DOCKED_WINDOW_ID}:${headingId}:${String(channelId)}`}>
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
