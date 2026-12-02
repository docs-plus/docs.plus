import { setDocumentFollow, updateChannelNotifState } from '@api'
import { channelNotifStateKey } from '@components/chatroom/hooks/useNotificationToggle'
import { armCompareFromLastLeft } from '@components/pages/history/armCompareFromLastLeft'
import {
  normalizeToPlainHistoryHash,
  parseHistoryHash
} from '@components/pages/history/historyShareUrl'
import { openChatAtMessage } from '@components/PanelFeedItem'
import { PanelFeedSkeleton } from '@components/PanelFeedSkeleton'
import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { TabbedPanelBody } from '@components/TabbedPanelBody'
import { documentFollowKey } from '@components/TipTap/toolbar/useDocumentFollow'
import * as toast from '@components/toast'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import type { PanelTabOption } from '@components/ui/PanelTabBar'
import { padUrlCore } from '@docs.plus/pad-url'
import { useDismissPanelBeforeNavigate } from '@hooks/useDismissPanel'
import { useFeedItemExit } from '@hooks/useFeedItemExit'
import { openOverlayHash } from '@hooks/useHashOverlay'
import { Icons } from '@icons'
import {
  type NotificationFeedScope,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useMarkNotificationUnread
} from '@services/notificationClient'
import { isSystemNotification, resolveNotificationWorkspaceId } from '@services/notifications/keys'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
import type { PanelSurfaceVariant, TNotification, TTab } from '@types'
import { twMerge } from '@utils/twMerge'
import { useRouter } from 'next/router'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LuInbox } from 'react-icons/lu'

import { actionUrlSlug, NotificationItem } from './components/NotificationItem'
import { NotificationMarkAllReadButton } from './components/NotificationMarkAllReadButton'
import { useNotificationPanelFeed } from './feed/useNotificationPanelFeed'
import { useNotificationContextResolver } from './hooks/useNotificationContextResolver'

export interface NotificationPanelProps {
  variant?: PanelSurfaceVariant
  defaultScope?: NotificationFeedScope
}

const SCOPE_OPTIONS: readonly [NotificationFeedScope, string][] = [
  ['workspace', 'This doc'],
  ['all', 'All docs']
]

const EMPTY_COPY: Record<TTab, { title: string; body: string }> = {
  Unread: {
    title: 'You’re all caught up.',
    body: 'New notifications will appear here.'
  },
  Mentions: {
    title: 'No unread mentions.',
    body: 'When someone mentions you with @, it will appear here.'
  },
  Read: {
    title: 'No read notifications yet.',
    body: 'Notifications you’ve already read will appear here.'
  }
}

export const NotificationPanel = ({
  variant = 'popover',
  defaultScope
}: NotificationPanelProps) => {
  const workspaceId = useStore(selectDocumentId)
  const hasWorkspace = Boolean(workspaceId)
  const profile = useAuthStore((state) => state.profile)
  const queryClient = useQueryClient()
  const router = useRouter()
  const dismissBeforeNavigate = useDismissPanelBeforeNavigate(variant)
  const isSheet = variant === 'sheet'

  const sheetAnchorRef = useRef<HTMLDivElement>(null)
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setPortalRoot(
      isSheet ? (sheetAnchorRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null) : null
    )
  }, [isSheet])

  const [scope, setScope] = useState<NotificationFeedScope>(
    () => defaultScope ?? (hasWorkspace ? 'workspace' : 'all')
  )
  const effectiveScope: NotificationFeedScope = hasWorkspace ? scope : 'all'
  const [activeTab, setActiveTab] = useState<TTab>('Unread')

  const {
    notifications,
    tabCounts,
    isLoading,
    isLoadingMore,
    hasMore,
    isError,
    retry,
    sentinelRef
  } = useNotificationPanelFeed({
    scope: effectiveScope,
    workspaceId: effectiveScope === 'workspace' ? workspaceId : null,
    tab: activeTab
  })

  const { resolvePadTitle, resolveHeadingTitle } = useNotificationContextResolver(notifications)
  const { mutate: markRead } = useMarkNotificationRead()
  const { mutate: markUnread } = useMarkNotificationUnread()
  const { mutate: markAllRead, isPending: isMarkingAllRead } = useMarkAllNotificationsRead(
    effectiveScope === 'workspace' ? workspaceId : null
  )
  const { isExiting, runWithExit } = useFeedItemExit<string>()

  const tabs = useMemo<readonly PanelTabOption<TTab>[]>(
    () => [
      { label: 'Unread', count: tabCounts.unread },
      { label: 'Mentions', count: tabCounts.mentions },
      { label: 'Read' }
    ],
    [tabCounts.unread, tabCounts.mentions]
  )

  const handleOpenSettings = useCallback(async () => {
    await dismissBeforeNavigate()
    openOverlayHash('settings', 'notifications')
  }, [dismissBeforeNavigate])

  const handleMarkAsRead = useCallback(
    (notification: TNotification) => {
      if (notification.readed_at != null) return
      runWithExit(notification.id, () => markRead(notification))
    },
    [runWithExit, markRead]
  )

  const handleMarkAsUnread = useCallback(
    (notification: TNotification) => {
      if (notification.readed_at == null) return
      runWithExit(notification.id, () => markUnread(notification))
    },
    [runWithExit, markUnread]
  )

  const handleMarkAllRead = useCallback(() => {
    const targetWorkspaceId = effectiveScope === 'workspace' ? workspaceId || null : null
    markAllRead(targetWorkspaceId, {
      onSuccess: () => {
        if (activeTab !== 'Read') setActiveTab('Read')
      }
    })
  }, [effectiveScope, workspaceId, markAllRead, activeTab])

  const handleViewNotification = useCallback(
    (notification: TNotification, resolvedSlug?: string | null) => {
      void (async () => {
        const slug = resolvedSlug || actionUrlSlug(notification.action_url)
        const isContentChange = notification.type === 'content_change'
        const isSystem = isSystemNotification(notification)

        if (notification.readed_at == null) markRead(notification)

        if (isContentChange) {
          const targetDocId = resolveNotificationWorkspaceId(notification)
          if (slug && typeof targetDocId === 'string') {
            void armCompareFromLastLeft(targetDocId, profile?.id, {
              baselineAt: notification.baseline_at,
              origin: 'notification'
            })
          }
          await dismissBeforeNavigate()
          if (!slug) return

          const compareHash = notification.baseline_at
            ? `history?compare=since&since=${encodeURIComponent(notification.baseline_at)}`
            : 'history?compare=since'

          // Compare slugs, not paths: the live address may carry the reader's filter terms.
          if (slug !== padUrl.read()?.slug) {
            void router.push(`${padUrl.link({ kind: 'document', slug }, 'path')}#${compareHash}`)
            return
          }
          const historyHash = parseHistoryHash(window.location.hash)
          if (!historyHash.isHistory) {
            window.location.hash = compareHash
            return
          }
          if (historyHash.version != null) normalizeToPlainHistoryHash()
          return
        }

        if (isSystem) {
          await dismissBeforeNavigate()
          openOverlayHash('settings', 'notifications')
          return
        }

        await dismissBeforeNavigate()

        const targetWorkspaceId = notification.workspace_id
        const isDifferentPad =
          !workspaceId || (Boolean(targetWorkspaceId) && targetWorkspaceId !== workspaceId)
        if (isDifferentPad && notification.channel_id && slug) {
          void router.push(
            padUrlCore.format(
              {
                kind: 'chat',
                linkId: notification.channel_id,
                messageId: notification.message_id ?? undefined
              },
              { origin: window.location.origin, slug },
              'path'
            )
          )
          return
        }
        if (isDifferentPad && notification.action_url) {
          const parsed = padUrl.read(notification.action_url)
          if (parsed?.path) {
            void router.push(parsed.path)
            return
          }
        }

        openChatAtMessage(notification.channel_id, notification.message_id)
      })()
    },
    [markRead, profile?.id, dismissBeforeNavigate, router, workspaceId]
  )

  const handleMuteHeading = useCallback(
    (notification: TNotification) => {
      if (!profile?.id || !notification.channel_id) return
      const channelId = notification.channel_id
      const memberId = profile.id
      void (async () => {
        try {
          const { error } = await updateChannelNotifState({
            channelId,
            memberId,
            notifState: 'MUTED'
          })
          if (error) throw error
          queryClient.setQueryData(channelNotifStateKey(channelId, memberId), 'MUTED')
          toast.Success('Heading chat muted.')
        } catch {
          toast.Error('Couldn’t mute this heading.')
        }
      })()
    },
    [profile?.id, queryClient]
  )

  const handleUnfollowDocument = useCallback(
    (notification: TNotification) => {
      const targetDocId = resolveNotificationWorkspaceId(notification)
      if (typeof targetDocId !== 'string') return
      void (async () => {
        try {
          const res = await setDocumentFollow({ documentId: targetDocId, follow: false })
          if (res.error || !res.data) throw res.error ?? new Error('Follow update failed')
          queryClient.setQueryData(documentFollowKey(targetDocId), false)
          toast.Success('Unfollowed document.')
        } catch {
          toast.Error('Couldn’t unfollow this document.')
        }
      })()
    },
    [queryClient]
  )

  const showSubRow = hasWorkspace || tabCounts.unread > 0
  const emptyCopy = EMPTY_COPY[activeTab]

  return (
    <div ref={sheetAnchorRef} className="contents">
      <PanelSurfaceShell
        variant={variant}
        title="Notifications"
        fillHeight
        bodyClassName="min-h-0 overflow-hidden"
        headerActions={
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            className={twMerge(
              'text-base-content/70 hover:text-base-content',
              isSheet && 'min-h-11 min-w-11'
            )}
            aria-label="Notification settings"
            tooltip="Notification settings"
            onClick={() => void handleOpenSettings()}>
            <Icons.settings size={isSheet ? 20 : 16} aria-hidden="true" />
          </Button>
        }>
        {showSubRow && (
          <div className="border-base-300 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
            {hasWorkspace ? (
              <div
                role="group"
                aria-label="Notification scope"
                className="bg-base-200 border-base-300 rounded-field inline-flex items-center gap-0.5 border p-0.5">
                {SCOPE_OPTIONS.map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={effectiveScope === value}
                    onClick={() => setScope(value)}
                    className={twMerge(
                      'rounded-field focus-visible:ring-primary px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:outline-none',
                      isSheet && 'min-h-11 px-3',
                      effectiveScope === value
                        ? 'bg-base-100 text-base-content shadow-sm'
                        : 'text-base-content/70 hover:text-base-content'
                    )}>
                    {label}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-meta text-base-content/60 font-medium">All docs</span>
            )}

            {tabCounts.unread > 0 && (
              <NotificationMarkAllReadButton
                onClick={handleMarkAllRead}
                loading={isMarkingAllRead}
                disabled={isMarkingAllRead}
                touchTarget={isSheet}
              />
            )}
          </div>
        )}

        <TabbedPanelBody
          variant={variant}
          tabs={tabs}
          activeTab={activeTab}
          onSelect={setActiveTab}
          items={notifications}
          getItemKey={(notification) => notification.id}
          isLoading={isLoading}
          isLoadingMore={isLoadingMore}
          hasMore={hasMore}
          sentinelRef={sentinelRef}
          renderItem={(notification) => {
            const padInfo = resolvePadTitle(notification)
            return (
              <NotificationItem
                notification={notification}
                variant={variant}
                exiting={isExiting(notification.id)}
                portalRoot={portalRoot}
                padTitle={padInfo.title}
                padSlug={padInfo.slug}
                headingTitle={resolveHeadingTitle(notification)}
                showPadContext={effectiveScope === 'all'}
                onView={handleViewNotification}
                onMarkAsRead={handleMarkAsRead}
                onMarkAsUnread={handleMarkAsUnread}
                onMuteHeading={handleMuteHeading}
                onUnfollowDocument={handleUnfollowDocument}
              />
            )
          }}
          loadingSkeleton={<PanelFeedSkeleton count={isSheet ? 5 : 4} typeIcon />}
          emptyState={<EmptyState icon={LuInbox} title={emptyCopy.title} body={emptyCopy.body} />}
          isError={isError}
          errorState={
            <EmptyState tone="error" title="Couldn’t load notifications." onRetry={retry} />
          }
        />
      </PanelSurfaceShell>
    </div>
  )
}
