import { PanelFeedItem, PanelFeedMediaHint } from '@components/PanelFeedItem'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import {
  ContextMenuDivider,
  ContextMenuRow,
  MenuItem,
  useContextMenuContext
} from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import type { ResolvedNotificationContext } from '@services/notifications'
import type { PanelSurfaceVariant, TNotification } from '@types'
import { formatTimeAgo } from '@utils/formatTime'
import { twMerge } from '@utils/twMerge'
import { memo } from 'react'
import { LuTriangleAlert } from 'react-icons/lu'

import NotificationIcon from './NotificationIcon'

export interface NotificationItemProps {
  notification: TNotification
  context: ResolvedNotificationContext
  variant?: PanelSurfaceVariant
  exiting?: boolean
  /** Shared sheet dialog root resolved once by `NotificationPanel`. */
  portalRoot?: HTMLElement | null
  showPadContext?: boolean
  onView: (notification: TNotification, padSlug?: string | null) => void
  onMarkAsRead: (notification: TNotification) => void
  onMarkAsUnread: (notification: TNotification) => void
  onMuteHeading?: (notification: TNotification) => void
  onUnfollowDocument?: (notification: TNotification) => void
}

function actionVerbFor(type: string, hasContext: boolean): string {
  switch (type) {
    case 'mention':
      return hasContext ? 'mentioned you in' : 'mentioned you'
    case 'reply':
      return hasContext ? 'replied in' : 'replied'
    case 'reaction':
      return hasContext ? 'reacted in' : 'reacted'
    case 'channel_event':
      return hasContext ? 'posted in' : 'posted an update'
    case 'invitation':
      return 'invited you'
    case 'content_change':
      return 'changed since you left'
    default:
      return hasContext ? 'commented in' : 'commented'
  }
}

interface OverflowItemsProps {
  notification: TNotification
  context: ResolvedNotificationContext
  isUnread: boolean
  onMarkAsRead: (notification: TNotification) => void
  onMarkAsUnread: (notification: TNotification) => void
  onMuteHeading?: (notification: TNotification) => void
  onUnfollowDocument?: (notification: TNotification) => void
}

function NotificationOverflowItems({
  notification,
  context,
  isUnread,
  onMarkAsRead,
  onMarkAsUnread,
  onMuteHeading,
  onUnfollowDocument
}: OverflowItemsProps) {
  const { setIsOpen } = useContextMenuContext()
  const { copy } = useCopyToClipboard({
    successMessage: 'Link copied!',
    errorMessage: 'Couldn’t copy link'
  })

  const close = () => setIsOpen(false)
  const copyUrl = context.copyUrl
  const canMute = context.canMuteHeading && Boolean(onMuteHeading)
  const canUnfollow = context.canUnfollowDocument && Boolean(onUnfollowDocument)

  return (
    <>
      {copyUrl && (
        <MenuItem
          onClick={() => {
            void copy(copyUrl)
            close()
          }}>
          <ContextMenuRow icon={<Icons.link size={16} aria-hidden />}>Copy link</ContextMenuRow>
        </MenuItem>
      )}

      {isUnread ? (
        <MenuItem
          onClick={() => {
            onMarkAsRead(notification)
            close()
          }}>
          <ContextMenuRow icon={<Icons.check size={16} aria-hidden />}>Mark as read</ContextMenuRow>
        </MenuItem>
      ) : (
        <MenuItem
          onClick={() => {
            onMarkAsUnread(notification)
            close()
          }}>
          <ContextMenuRow icon={<Icons.mail size={16} aria-hidden />}>
            Mark as unread
          </ContextMenuRow>
        </MenuItem>
      )}

      {(canMute || canUnfollow) && <ContextMenuDivider />}

      {canMute && (
        <MenuItem
          onClick={() => {
            onMuteHeading?.(notification)
            close()
          }}>
          <ContextMenuRow icon={<Icons.notificationsOff size={16} aria-hidden />}>
            Mute this heading
          </ContextMenuRow>
        </MenuItem>
      )}

      {canUnfollow && (
        <MenuItem
          onClick={() => {
            onUnfollowDocument?.(notification)
            close()
          }}>
          <ContextMenuRow icon={<Icons.notificationsOff size={16} aria-hidden />}>
            Unfollow document
          </ContextMenuRow>
        </MenuItem>
      )}
    </>
  )
}

function NotificationItemComponent({
  notification,
  context,
  variant = 'popover',
  exiting = false,
  portalRoot,
  showPadContext = false,
  onView,
  onMarkAsRead,
  onMarkAsUnread,
  onMuteHeading,
  onUnfollowDocument
}: NotificationItemProps) {
  const isSheet = variant === 'sheet'
  const isUnread = notification.readed_at == null
  const isContentChange = context.kind.navigation === 'compare-since'
  const isSystem = context.kind.navigation === 'settings'
  const hasSender = Boolean(notification.sender?.id)
  const resolvedSlug = context.padSlug
  const resolvedPadName = context.padTitle?.trim() || 'Untitled document'
  const senderName =
    notification.sender?.display_name?.trim() ||
    notification.sender?.full_name?.trim() ||
    notification.sender?.username?.trim() ||
    'Someone'

  const contextParts: string[] = []
  if (context.headingTitle) contextParts.push(context.headingTitle)
  if (showPadContext && context.padTitle) contextParts.push(context.padTitle)
  const hasContext = contextParts.length > 0

  return (
    <PanelFeedItem
      exiting={exiting}
      className={twMerge('gap-2.5', isUnread && 'bg-primary/[0.04]')}>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="flex w-2 shrink-0 justify-center">
          {isUnread && (
            <>
              <span className="bg-primary size-2 rounded-full" aria-hidden="true" />
              <span className="sr-only">Unread</span>
            </>
          )}
        </span>
        <div className="size-8 shrink-0">
          {isSystem ? (
            <div
              className="bg-warning/15 text-warning flex size-8 items-center justify-center rounded-full"
              aria-hidden="true">
              <LuTriangleAlert size={18} />
            </div>
          ) : isContentChange && !hasSender ? (
            <div
              className="bg-base-200 text-base-content/70 flex size-8 items-center justify-center rounded-full"
              aria-hidden="true">
              <Icons.pencil size={16} />
            </div>
          ) : hasSender ? (
            <Avatar face={notification.sender} clickable={false} size="sm" />
          ) : (
            <div
              className="bg-base-200 text-base-content/70 flex size-8 items-center justify-center rounded-full"
              aria-hidden="true">
              <Icons.notifications size={16} />
            </div>
          )}
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-sm leading-snug">
          {!isContentChange && !isSystem && (
            <span className="shrink-0">
              <NotificationIcon type={notification.type} size={14} />
            </span>
          )}
          <p className="text-base-content/70 flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1">
            {isSystem ? (
              <>
                <span className="text-base-content font-semibold">System</span>
                <span aria-hidden="true">·</span>
                <span>Alert</span>
              </>
            ) : isContentChange ? (
              <>
                <bdi className="text-base-content max-w-full truncate font-semibold">
                  {resolvedPadName}
                </bdi>
                <span>{actionVerbFor('content_change', false)}</span>
              </>
            ) : (
              <>
                <bdi className="text-base-content max-w-[12rem] truncate font-semibold">
                  {senderName}
                </bdi>
                <span>{actionVerbFor(notification.type, hasContext)}</span>
                {hasContext && (
                  <span className="text-base-content min-w-0 truncate font-medium">
                    {contextParts.map((part, idx) => (
                      <span key={`${part}-${idx}`}>
                        {idx > 0 && (
                          <span className="text-base-content/50 mx-1" aria-hidden="true">
                            ·
                          </span>
                        )}
                        <bdi>{part}</bdi>
                      </span>
                    ))}
                  </span>
                )}
              </>
            )}
          </p>
        </div>

        {notification.message_preview && (
          <div className="mt-1.5 flex w-full min-w-0 items-start gap-2">
            <PanelFeedMediaHint preview={notification.message_preview} />
            <p
              dir="auto"
              className="bg-base-200 text-base-content/70 rounded-field line-clamp-2 min-w-0 flex-1 px-2 py-1 text-sm">
              {notification.message_preview}
            </p>
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <time dateTime={notification.created_at} className="text-base-content/60 text-xs">
            {formatTimeAgo(notification.created_at)}
          </time>

          {isUnread && (
            <Button
              variant="ghost"
              size="xs"
              className={twMerge('text-base-content/70', isSheet && 'min-h-11 px-2.5')}
              onClick={() => onMarkAsRead(notification)}
              disabled={exiting}
              aria-busy={exiting}>
              Mark as read
            </Button>
          )}

          <Button
            variant="quiet"
            className={twMerge('ml-auto', isSheet && 'min-h-11 px-2')}
            onClick={() => onView(notification, resolvedSlug)}
            disabled={exiting}>
            {context.kind.ctaLabel}
          </Button>

          <DropdownMenu
            placement="bottom-end"
            className="z-[60]"
            disabled={exiting}
            portalRoot={isSheet ? (portalRoot ?? undefined) : undefined}
            trigger={({ ref, getProps }) => (
              <button
                ref={ref}
                type="button"
                aria-label="Notification actions"
                disabled={exiting}
                {...getProps()}
                className={twMerge(
                  'text-base-content/70 hover:bg-base-200 hover:text-base-content rounded-field focus-visible:ring-primary inline-flex shrink-0 items-center justify-center transition-colors focus-visible:ring-2 focus-visible:outline-none',
                  isSheet ? 'min-h-11 min-w-11' : 'size-7'
                )}>
                <Icons.moreVertical size={16} aria-hidden="true" />
              </button>
            )}>
            <NotificationOverflowItems
              notification={notification}
              context={context}
              isUnread={isUnread}
              onMarkAsRead={onMarkAsRead}
              onMarkAsUnread={onMarkAsUnread}
              onMuteHeading={onMuteHeading}
              onUnfollowDocument={onUnfollowDocument}
            />
          </DropdownMenu>
        </div>
      </div>
    </PanelFeedItem>
  )
}

export const NotificationItem = memo(NotificationItemComponent)
