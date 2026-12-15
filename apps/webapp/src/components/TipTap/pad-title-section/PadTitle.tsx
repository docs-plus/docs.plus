import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import {
  notificationBellAriaLabel,
  NotificationBellBadge
} from '@components/notificationPanel/components/NotificationBellBadge'
import { NotificationPanelSkeleton } from '@components/notificationPanel/components/NotificationPanelSkeleton'
import { useFadeAfterFirstSync } from '@components/pages/document/hooks/useFadeAfterFirstSync'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import { DocsPlusIcon, Icons } from '@icons'
import { useNotificationCounts } from '@services/notifications'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useStore, useThemeStore } from '@stores'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import React, { useCallback, useState } from 'react'

import DocTitle from '../DocTitle'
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
          shape="circle"
          className="relative"
          onClick={() => onOpenChange(!open)}
          aria-label={notificationBellAriaLabel(workspace.direct, workspace.passive)}>
          <Icons.notifications size={20} className="text-base-content/70" aria-hidden="true" />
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
              <DocumentTitleMenu />
            </div>
            <ProviderSyncStatus />
            <FilterBar displayResetButton={true} />
          </div>

          <DocumentAccessIndicator />
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {isAuthServiceAvailable && <PresentUsers />}

          <ShareSplitButton />

          {/* History is readable without a session. */}
          <Button
            variant="ghost"
            shape="circle"
            onClick={() => (window.location.hash = 'history')}
            tooltip="Version history"
            tooltipPlacement="bottom"
            aria-label="Version history">
            <Icons.history size={20} className="text-base-content/70" />
          </Button>

          {isAuthServiceAvailable && isSignedIn && (
            <DesktopNotificationBell
              open={isNotificationsOpen}
              onOpenChange={setNotificationsOpen}
            />
          )}

          {isAuthServiceAvailable && (
            <>
              {user ? (
                <Button
                  variant="ghost"
                  shape="circle"
                  size="lg"
                  className="border-0 p-0"
                  onClick={() => settings.open()}
                  aria-label="Profile"
                  tooltip="Profile"
                  tooltipPlacement="bottom">
                  <Avatar face={user} clickable={false} size="lg" className="pointer-events-none" />
                </Button>
              ) : isSignedIn ? (
                <div className="skeleton size-12 shrink-0 rounded-full" aria-hidden />
              ) : (
                <>
                  {/* A signed-out reader cannot open Settings, so cycle light, dark, system here. */}
                  <Button
                    variant="ghost"
                    shape="circle"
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
                      <Icons.moon size={20} className="text-base-content/70" />
                    ) : themePreference === 'system' ? (
                      <Icons.monitor size={20} className="text-base-content/70" />
                    ) : (
                      <Icons.sun size={20} className="text-base-content/70" />
                    )}
                  </Button>
                  <Button variant="neutral" size="sm" onClick={() => openInlineSignInDialog()}>
                    Sign in
                  </Button>
                </>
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
