import { useModal } from '@components/ui/ModalDrawer'
import { Icons } from '@icons'
import { useChannelUnread } from '@services/channelUnread'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useChatWindowsStore, useStore } from '@stores'
import { twMerge } from '@utils/twMerge'

import { tocActions } from './hooks'
import { TocRow } from './TocRow'
import { TocRowTrail } from './TocRowTrail'
import { useTocSurface } from './TocSurfaceContext'

export function TocHeader() {
  const { isDesktop, isFullChat } = useTocSurface()

  const docMetadata = useStore((state) => state.settings.metadata)
  const workspaceId = useStore(selectDocumentId)
  const modal = useModal()
  const closeModal = !isDesktop ? modal?.close : undefined

  const isActive = useChatWindowsStore((state) => state.docked?.headingId === workspaceId)
  const { unreadCount, hasMessages } = useChannelUnread({
    headingId: workspaceId ?? '',
    includeActivity: isFullChat
  })

  const handleClick = (e: React.MouseEvent) => {
    if (isDesktop && e.shiftKey && workspaceId) {
      headingChat.popOutToFloating(workspaceId)
      return
    }
    if (isFullChat && workspaceId) {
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
      headingChat.openFromTrigger({
        headingId: workspaceId,
        shiftKey: e.shiftKey,
        toggle: true,
        focusComposer: isDesktop
      })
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

  const srSuffix = isFullChat
    ? `, Document chat${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`
    : undefined

  return (
    <TocRow
      headingId={workspaceId || 'doc-title'}
      title={docMetadata?.title ?? ''}
      isActive={isActive}
      className={twMerge(
        'cursor-pointer',
        isFullChat && 'min-h-10 items-start py-1.5 pointer-coarse:min-h-11'
      )}
      titleClassName={twMerge(
        'font-semibold',
        isFullChat ? 'text-sm leading-snug break-words whitespace-normal' : 'text-base'
      )}
      leading={
        isFullChat ? <Icons.messagesSquare size={16} className="shrink-0" aria-hidden /> : null
      }
      subtitle={
        isFullChat ? (
          <span
            aria-hidden="true"
            className={twMerge(
              'text-xs leading-tight font-normal whitespace-normal',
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
        isFullChat && workspaceId
          ? padUrl.link({ kind: 'chat', linkId: workspaceId })
          : padUrl.link({ kind: 'document' })
      }
      onTitleClick={(e) => {
        e.preventDefault()
        handleClick(e)
      }}
      onRowClick={isFullChat ? handleClick : undefined}
      trail={trail}
    />
  )
}
