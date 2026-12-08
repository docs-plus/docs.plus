import { useModal } from '@components/ui/ModalDrawer'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'

import { tocActions } from './hooks'
import { TOC_CLASSES } from './tocClasses'
import { TocRow } from './TocRow'
import { TocRowTrail } from './TocRowTrail'
import { type TocDensity, useTocSurface } from './TocSurfaceContext'

interface TocHeaderProps {
  /** Override surface density when mounted standalone outside `TocMobile` (e.g. `TocModal`). */
  variant?: TocDensity
}

export function TocHeader({ variant }: TocHeaderProps = {}) {
  const surface = useTocSurface()
  const density = variant ?? surface.density
  const isDesktop = density === 'desktop'
  const isFullDesktop = isDesktop && surface.isFullChat

  const docMetadata = useStore((state) => state.settings.metadata)
  const workspaceId = useStore(selectDocumentId)
  const modal = useModal()
  const closeModal = !isDesktop ? modal?.close : undefined

  const isActive = useChatStore((state) => state.chatRoom.headingId === workspaceId)
  const { unreadCount, hasMessages } = useChannelUnread({
    headingId: workspaceId ?? '',
    includeActivity: isFullDesktop
  })

  const handleClick = (e: React.MouseEvent) => {
    if (isFullDesktop && workspaceId) {
      const isKeyboard = e.detail === 0
      headingChat.open({
        kind: 'heading',
        headingId: workspaceId,
        focusComposer: !isKeyboard,
        unfoldAncestors: false,
        syncUrl: 'replace'
      })
      return
    }
    tocActions.navigateToDocTitle({ openChat: true })
  }

  const handleChatClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (workspaceId) {
      headingChat.open({ kind: 'heading', headingId: workspaceId, toggle: true })
    }
    if (!isDesktop) {
      closeModal?.()
    }
  }

  const trail = workspaceId ? (
    <TocRowTrail
      headingId={workspaceId}
      headingTitle={docMetadata?.title || 'Document'}
      unreadCount={unreadCount}
      isActive={isActive}
      hasMessages={hasMessages}
      maxAvatars={3}
      triggerClassName={!isDesktop ? 'min-h-11 min-w-11 rounded-full' : undefined}
      onChatClick={handleChatClick}
    />
  ) : null

  if (!isDesktop) {
    return (
      <div className="border-base-300 bg-base-100 isolate z-30 shrink-0 border-b px-4 py-3">
        <div className="group relative flex items-center justify-between gap-3">
          <span className="text-base-content text-xl font-semibold">{docMetadata?.title}</span>
          {trail}
        </div>
      </div>
    )
  }

  const srSuffix = isFullDesktop
    ? `, Document chat${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`
    : undefined

  return (
    <TocRow
      headingId={workspaceId || 'doc-title'}
      title={docMetadata?.title ?? ''}
      isActive={isActive}
      className={twMerge(
        TOC_CLASSES.headerRow,
        'cursor-pointer',
        isFullDesktop && 'min-h-10 items-center py-1 pointer-coarse:min-h-11'
      )}
      titleClassName={twMerge(
        'font-semibold',
        isFullDesktop ? 'truncate text-sm leading-tight' : 'text-base'
      )}
      leading={
        isFullDesktop ? <Icons.messagesSquare size={16} className="shrink-0" aria-hidden /> : null
      }
      subtitle={
        isFullDesktop ? (
          <span
            aria-hidden="true"
            className={twMerge(
              'truncate text-xs leading-tight font-normal',
              isActive
                ? 'text-current opacity-100'
                : 'text-base-content/70 group-hover:text-base-content group-focus-within:text-base-content'
            )}>
            Document chat
          </span>
        ) : undefined
      }
      srSuffix={srSuffix}
      titleHref={
        isFullDesktop && workspaceId
          ? padUrl.link({ kind: 'chat', linkId: workspaceId })
          : padUrl.link({ kind: 'document' })
      }
      onTitleClick={(e) => {
        e.preventDefault()
        handleClick(e)
      }}
      onRowClick={isFullDesktop ? handleClick : undefined}
      trail={trail}
    />
  )
}
