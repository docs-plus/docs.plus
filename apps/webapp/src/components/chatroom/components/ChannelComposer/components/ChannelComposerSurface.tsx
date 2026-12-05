import { useChatroomContext } from '@components/chatroom/ChatroomContext'
import { twMerge } from '@utils/twMerge'
import type { ReactNode } from 'react'

type Props = {
  children: ReactNode
  className?: string
}

export function ChannelComposerSurface({ children, className }: Props) {
  const { variant } = useChatroomContext()
  const isDesktop = variant === 'desktop'

  return (
    <div
      className={twMerge(
        'channel-composer-surface border-base-300 bg-base-200 flex w-full items-center justify-center border px-3 py-3',
        isDesktop
          ? 'rounded-field mx-auto mb-2 w-[98%] group-data-[chat-layout=full]/chat:w-[calc(100%-1.5rem)] group-data-[chat-layout=full]/chat:max-w-[52rem]'
          : 'rounded-t-box border-b-0',
        className
      )}>
      {children}
    </div>
  )
}
