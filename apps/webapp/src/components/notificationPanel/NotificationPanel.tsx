import { PanelFeedSkeleton } from '@components/PanelFeedSkeleton'
import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { TabbedPanelBody } from '@components/TabbedPanelBody'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import type { PanelTabOption } from '@components/ui/PanelTabBar'
import { useDismissPanelBeforeNavigate } from '@hooks/useDismissPanel'
import { useFeedItemExit } from '@hooks/useFeedItemExit'
import { openOverlayHash } from '@hooks/useHashOverlay'
import { usePanelFeedSentinel } from '@hooks/usePanelFeedSentinel'
import { Icons } from '@icons'
import { type NotificationFeedScope, useNotificationInbox } from '@services/notifications'
import { selectDocumentId, useStore } from '@stores'
import type { PanelSurfaceVariant, TNotification, TTab } from '@types'
import { twMerge } from '@utils/twMerge'
import { useRouter } from 'next/router'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LuInbox } from 'react-icons/lu'

import { NotificationItem } from './components/NotificationItem'
import { NotificationMarkAllReadButton } from './components/NotificationMarkAllReadButton'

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

  const inbox = useNotificationInbox({
    scope: effectiveScope,
    workspaceId: effectiveScope === 'workspace' ? workspaceId : null,
    tab: activeTab
  })
  const sentinelRef = usePanelFeedSentinel({
    hasMore: inbox.hasMore,
    isLoadingMore: inbox.isLoadingMore,
    loadMore: inbox.loadMore
  })
  const { isExiting, runWithExit } = useFeedItemExit<string>()

  const tabs = useMemo<readonly PanelTabOption<TTab>[]>(
    () => [
      {
        label: 'Unread',
        count: inbox.tabCounts.unread,
        countVariant: inbox.tabCounts.direct > 0 ? 'error' : 'tint'
      },
      {
        label: 'Mentions',
        count: inbox.tabCounts.mentions,
        countVariant: 'error'
      },
      { label: 'Read' }
    ],
    [inbox.tabCounts.unread, inbox.tabCounts.direct, inbox.tabCounts.mentions]
  )

  const handleOpenSettings = useCallback(async () => {
    await dismissBeforeNavigate()
    openOverlayHash('settings', 'notifications')
  }, [dismissBeforeNavigate])

  const { act } = inbox

  const handleMarkAsRead = useCallback(
    (notification: TNotification) => {
      if (notification.readed_at != null) return
      runWithExit(notification.id, () => {
        void act({ kind: 'read', notification }).catch(() => {})
      })
    },
    [runWithExit, act]
  )

  const handleMarkAsUnread = useCallback(
    (notification: TNotification) => {
      if (notification.readed_at == null) return
      runWithExit(notification.id, () => {
        void act({ kind: 'unread', notification }).catch(() => {})
      })
    },
    [runWithExit, act]
  )

  const handleMarkAllRead = useCallback(() => {
    const targetWorkspaceId = effectiveScope === 'workspace' ? workspaceId || null : null
    void act({ kind: 'read-all', workspaceId: targetWorkspaceId })
      .then(() => {
        if (activeTab !== 'Read') setActiveTab('Read')
      })
      .catch(() => {})
  }, [effectiveScope, workspaceId, act, activeTab])

  const handleViewNotification = useCallback(
    (notification: TNotification, resolvedSlug?: string | null) => {
      void act({
        kind: 'open',
        notification,
        resolvedSlug,
        beforeNavigate: dismissBeforeNavigate,
        push: (href) => void router.push(href)
      }).catch(() => {})
    },
    [act, dismissBeforeNavigate, router]
  )

  const handleMuteHeading = useCallback(
    (notification: TNotification) => {
      void act({ kind: 'mute-heading', notification })
    },
    [act]
  )

  const handleUnfollowDocument = useCallback(
    (notification: TNotification) => {
      void act({ kind: 'unfollow-doc', notification })
    },
    [act]
  )

  const showSubRow = hasWorkspace || inbox.tabCounts.unread > 0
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

            {inbox.tabCounts.unread > 0 && (
              <NotificationMarkAllReadButton
                onClick={handleMarkAllRead}
                loading={inbox.isMarkingAllRead}
                disabled={inbox.isMarkingAllRead}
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
          items={inbox.items}
          getItemKey={(notification) => notification.id}
          isLoading={inbox.isLoading}
          isLoadingMore={inbox.isLoadingMore}
          hasMore={inbox.hasMore}
          sentinelRef={sentinelRef}
          renderItem={(notification) => (
            <NotificationItem
              notification={notification}
              context={inbox.resolveContext(notification)}
              variant={variant}
              exiting={isExiting(notification.id)}
              portalRoot={portalRoot}
              showPadContext={effectiveScope === 'all'}
              onView={handleViewNotification}
              onMarkAsRead={handleMarkAsRead}
              onMarkAsUnread={handleMarkAsUnread}
              onMuteHeading={handleMuteHeading}
              onUnfollowDocument={handleUnfollowDocument}
            />
          )}
          loadingSkeleton={<PanelFeedSkeleton count={isSheet ? 5 : 4} typeIcon />}
          emptyState={<EmptyState icon={LuInbox} title={emptyCopy.title} body={emptyCopy.body} />}
          isError={inbox.isError}
          errorState={
            <EmptyState tone="error" title="Couldn’t load notifications." onRetry={inbox.retry} />
          }
        />
      </PanelSurfaceShell>
    </div>
  )
}
