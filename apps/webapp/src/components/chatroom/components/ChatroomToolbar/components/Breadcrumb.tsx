import { Icons } from '@icons'
import { CHAT_OPEN } from '@services/eventsHub'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import PubSub from 'pubsub-js'
import React, { useCallback } from 'react'

import { useChatroomContext } from '../../../ChatroomContext'
import { useHeadingBreadcrumbPath } from '../../../hooks/useHeadingBreadcrumbPath'
import type { HeadingBreadcrumbItem } from '../../../utils/buildHeadingPath'
import { ChatroomBreadcrumbSkeleton } from '../../skeleton'

type Props = {
  className?: string
}

export const Breadcrumb = ({ className }: Props) => {
  const { variant } = useChatroomContext()
  const headingId = useChatStore((state) => state.chatRoom.headingId)
  const headingPath = useHeadingBreadcrumbPath()

  const workspaceId = useStore(selectDocumentId)
  const metadata = useStore((state) => state.settings.metadata)

  const openChatContainerHandler = useCallback(
    (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
      if (variant === 'mobile') return
      e.preventDefault()
      // The crumb href is the pad base for Copy link address; the click keeps the live filter.
      void padUrl.go({ kind: 'heading', headingId: heading.id, entry: 'push' })

      PubSub.publish(CHAT_OPEN, {
        headingId: heading.id,
        scroll2Heading: true
      })
    },
    [variant]
  )

  const scroll2Heading = (e: React.MouseEvent, heading: HeadingBreadcrumbItem) => {
    e.preventDefault()
    PubSub.publish(CHAT_OPEN, {
      headingId: heading.id,
      scroll2Heading: true,
      toggleRoom: false
    })
  }

  if (headingId === workspaceId) {
    return <span className="text-base-content truncate text-sm font-medium">{metadata.title}</span>
  }
  if (!headingPath || !headingId) {
    return <ChatroomBreadcrumbSkeleton variant="desktop" />
  }
  if (!headingPath.length) {
    return (
      <span
        className={twMerge(
          'text-base-content/60 min-w-0 flex-1 truncate text-sm font-medium',
          className
        )}>
        Removed section
      </span>
    )
  }

  return (
    <nav className={twMerge('flex min-w-0 flex-1', className)} aria-label="Breadcrumb">
      <ol className="flex min-w-0 items-center gap-1">
        {headingPath.map((heading, index) => {
          const isLast = headingPath.length - 1 === index
          return (
            <li
              key={heading.id}
              className="flex min-w-0 items-center gap-1"
              aria-current={isLast ? 'page' : undefined}>
              {index > 0 && (
                <Icons.chevronRight size={14} className="text-base-content/40 shrink-0" />
              )}
              {isLast ? (
                <button
                  onClick={(e) => scroll2Heading(e, heading)}
                  className="text-base-content hover:text-primary truncate text-sm font-medium transition-colors">
                  {heading.text}
                </button>
              ) : (
                <a
                  onClick={(e) => openChatContainerHandler(e, heading)}
                  href={heading.url}
                  className="text-base-content/60 hover:text-primary truncate text-sm transition-colors">
                  {heading.text}
                </a>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
