import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import {
  notificationBellAriaLabel,
  NotificationBellBadge
} from '@components/notificationPanel/components/NotificationBellBadge'
import { NotificationPanelSkeleton } from '@components/notificationPanel/components/NotificationPanelSkeleton'
import { useFadeAfterFirstSync } from '@components/pages/document/hooks/useFadeAfterFirstSync'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import { PadPopoverSurfaceHost } from '@components/TipTap/PadPopoverSurfaceHost'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { FoldedFocusReturn, FoldedPopoverAnchor } from '@components/ui/FoldedPopover'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { useHeaderCollapsed } from '@hooks/useHeaderCollapsed'
import { DocsPlusIcon, Icons } from '@icons'
import { useNotificationCounts } from '@services/notifications'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useStore, useThemeStore } from '@stores'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import React, { useCallback, useState } from 'react'

import DocTitle from '../DocTitle'
import { DocumentSettingsSkeleton } from '../toolbar/desktop/DocumentSettingsSkeleton'
import { DocumentTitleMenu } from './components/DocumentTitleMenu'
import { ShareSplitButton } from './components/ShareSplitButton'
import { DocumentAccessIndicator } from './DocumentAccessIndicator'
import FilterBar from './FilterBar'
import PresentUsers from './PresentUsers'
import ProviderSyncStatus from './ProviderSyncStatus'

const NotificationPanel = dynamic(
  () =>
    import('@components/notificationPanel/NotificationPanel').then((mod) => mod.NotificationPanel),
  { loading: (p) => <ChunkLoadFallback {...p} skeleton={<NotificationPanelSkeleton />} /> }
)

const DocumentSettingsPanel = dynamic(() => import('../toolbar/desktop/DocumentSettingsPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<DocumentSettingsSkeleton />} />
})

const HEADER_ICON_SIZE = 16

interface DesktopNotificationBellProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Isolated bell leaf so Realtime unread count ticks never re-render `PadTitle`. */
const DesktopNotificationBell = ({ open, onOpenChange }: DesktopNotificationBellProps) => {
  const workspaceId = useStore(selectDocumentId)
  const { workspace } = useNotificationCounts({ workspaceId, mode: 'realtime' })

  return (
    <Popover placement="bottom-end" open={open} onOpenChange={onOpenChange}>
      {/* Controlled `open` disables Popover's `useClick`, so the trigger owns its toggle. */}
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          shape="square"
          className="relative"
          onClick={() => onOpenChange(!open)}
          aria-label={notificationBellAriaLabel(workspace.direct, workspace.passive)}>
          <Icons.notifications
            size={HEADER_ICON_SIZE}
            className="text-base-content/70"
            aria-hidden="true"
          />
          <NotificationBellBadge
            direct={workspace.direct}
            passive={workspace.passive}
            size="sm"
            badgeClassName="absolute -top-1 -right-2"
            dotClassName="absolute top-1.5 right-1.5"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent className={popoverPanelClassName}>
        <NotificationPanel />
      </PopoverContent>
    </Popover>
  )
}

const PadTitle = () => {
  const user = useAuthStore((state) => state.profile)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const [fadeIn] = useFadeAfterFirstSync()
  const themePreference = useThemeStore((state) => state.preference)
  const setThemePreference = useThemeStore((state) => state.setPreference)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const fullRead = useStore((state) => state.settings.fullRead)
  const [isNotificationsOpen, setNotificationsOpen] = useState(false)
  const collapsed = useHeaderCollapsed()
  const [actionsElement, setActionsElement] = useState<HTMLDivElement | null>(null)
  const [titleMenuElement, setTitleMenuElement] = useState<HTMLButtonElement | null>(null)

  const openNotifications = useCallback(() => setNotificationsOpen(true), [])
  const settings = useSettingsOpener({ hashIntake: { notifications: openNotifications } })

  return (
    <>
      {/* Header bar; `border-b` is the sole line under the title row (toolbar uses `border-b` only). */}
      <header
        className={twMerge(
          fullRead
            ? 'hidden'
            : 'border-base-300 bg-base-100 relative z-30 flex h-14 w-full shrink-0 items-center gap-3 border-b px-3',
          'line-icons',
          !fullRead && fadeIn && 'motion-safe:animate-[doc-region-in_220ms_ease-out_both]'
        )}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Link
            href="/"
            className="rounded-field focus-visible:ring-primary shrink-0 focus-visible:ring-2 focus-visible:outline-none"
            aria-label="docs.plus home">
            <DocsPlusIcon size={34} />
          </Link>

          <div className="flex min-w-0 items-center gap-2">
            <div className="flex min-w-0 items-center gap-0.5">
              <DocTitle />
              <DocumentTitleMenu onElement={setTitleMenuElement} />
            </div>
            <ProviderSyncStatus />
            <FilterBar displayResetButton={true} />
          </div>

          <DocumentAccessIndicator />
        </div>

        <div ref={setActionsElement} className="flex shrink-0 items-center gap-3">
          {isAuthServiceAvailable && <PresentUsers />}

          <ShareSplitButton />

          {/* Below `md` the Title menu holds both, and the Details panel hangs off this group. */}
          <div className="flex items-center gap-1 max-md:hidden">
            {/* History is readable without a session. */}
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              onClick={() => (window.location.hash = 'history')}
              tooltip="Version history"
              tooltipPlacement="bottom"
              aria-label="Version history">
              <Icons.history size={HEADER_ICON_SIZE} className="text-base-content/70" />
            </Button>

            <Popover placement="bottom-end">
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  shape="square"
                  tooltip="Details"
                  tooltipPlacement="bottom"
                  aria-label="Details">
                  <Icons.info size={HEADER_ICON_SIZE} className="text-base-content/70" />
                </Button>
              </PopoverTrigger>
              <FoldedPopoverAnchor element={collapsed ? actionsElement : null} />
              <PopoverContent className={popoverPanelClassName}>
                <DocumentSettingsPanel />
                {collapsed && <FoldedFocusReturn element={titleMenuElement} />}
              </PopoverContent>
              <PadPopoverSurfaceHost surface="documentSettings" />
            </Popover>
          </div>

          {isAuthServiceAvailable && (
            <>
              {isSignedIn ? (
                <div className="flex items-center gap-3">
                  <DesktopNotificationBell
                    open={isNotificationsOpen}
                    onOpenChange={setNotificationsOpen}
                  />
                  {user ? (
                    <Button
                      variant="ghost"
                      shape="circle"
                      size="sm"
                      className="border-0 p-0"
                      onClick={() => settings.open()}
                      aria-label="Profile"
                      tooltip="Profile"
                      tooltipPlacement="bottom">
                      <Avatar
                        face={user}
                        clickable={false}
                        size="sm"
                        className="pointer-events-none"
                      />
                    </Button>
                  ) : (
                    <div className="skeleton size-8 shrink-0 rounded-full" aria-hidden />
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {/* A signed-out reader cannot open Settings, so cycle light, dark, system here. */}
                  <Button
                    variant="ghost"
                    size="sm"
                    shape="square"
                    onClick={() => {
                      const order = ['light', 'dark', 'system'] as const
                      const next =
                        order[(order.indexOf(themePreference as never) + 1) % order.length]
                      setThemePreference(next)
                    }}
                    tooltip={`Theme: ${themePreference}`}
                    tooltipPlacement="bottom"
                    aria-label={`Theme: ${themePreference}. Click to change.`}>
                    {themePreference === 'dark' ? (
                      <Icons.moon size={HEADER_ICON_SIZE} className="text-base-content/70" />
                    ) : themePreference === 'system' ? (
                      <Icons.monitor size={HEADER_ICON_SIZE} className="text-base-content/70" />
                    ) : (
                      <Icons.sun size={HEADER_ICON_SIZE} className="text-base-content/70" />
                    )}
                  </Button>
                  <Button variant="cancel" size="sm" onClick={() => openInlineSignInDialog()}>
                    Sign in
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </header>

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default PadTitle
