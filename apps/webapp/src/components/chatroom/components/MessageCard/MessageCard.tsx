import { useIsMessageHighlighted } from '@components/chatroom/hooks/useMessageHighlight'
import { TGroupedMsgRow } from '@types'

import MessageActions from './components/MessageActions'
import MessageContent from './components/MessageContent'
import { MessageFailedRow } from './components/MessageFailedRow'
import MessageFooter from './components/MessageFooter/MessageFooter'
import MessageHeader from './components/MessageHeader'
import { MessageLongPressMenu } from './components/MessageLongPressMenu'
import { MessageCardProvider } from './MessageCardContext'

type Props = {
  children: React.ReactNode
  index: number
  message: TGroupedMsgRow
  className?: string
  /** 'highlighted' renders inside the long-press portal — interaction handlers are suppressed there. */
  mode?: 'inline' | 'highlighted'
}

// Row-level memoization lives on `DesktopMessageBody` and `MobileMessageBody`
// so Virtuoso context flips bail out before building children or running mobile
// long-press subscriptions. Highlight uses per-id `useSyncExternalStore`.
const MessageCardComponent = ({ children, index, message, className, mode = 'inline' }: Props) => {
  const isFlash = useIsMessageHighlighted(message.id)
  return (
    <MessageCardProvider
      message={message}
      index={index}
      className={`${className ?? ''}${isFlash ? 'msg_card--flash' : ''}`}
      mode={mode}>
      {children}
    </MessageCardProvider>
  )
}

export const MessageCard = Object.assign(MessageCardComponent, {
  Actions: MessageActions,
  Header: MessageHeader,
  Content: MessageContent,
  Footer: MessageFooter,
  LongPressMenu: MessageLongPressMenu,
  FailedRow: MessageFailedRow
})
