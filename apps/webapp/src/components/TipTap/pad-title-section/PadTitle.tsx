import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import {
  notificationBellAriaLabel,
  NotificationBellBadge
} from '@components/notificationPanel/components/NotificationBellBadge'
import { NotificationPanelSkeleton } from '@components/notificationPanel/components/NotificationPanelSkeleton'
import { useFadeAfterFirstSync } from '@components/pages/document/hooks/useFadeAfterFirstSync'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import { shareOpenRequest } from '@components/TipTap/toolbar/desktop/popoverOpenRequest'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { ContextMenuRow, MenuItem } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { DocsPlusIcon, Icons } from '@icons'
import { useNotificationCounts } from '@services/notifications'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useStore, useThemeStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
import {
  canManageDocumentAccess,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { plainTitle } from '@utils/titleWrite'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import React, { useCallback, useRef, useState } from 'react'

import DocTitle from '../DocTitle'
import { PrivateIndicator, ReadOnlyIndicator } from './DocumentAccessChip'
import FilterBar from './FilterBar'
import { copyOrCreateDocumentInviteLink } from './hooks/useDocumentInvites'
import { PresentQrCodeDialog } from './PresentQrCode'
import PresentUsers from './PresentUsers'
import ProviderSyncStatus from './ProviderSyncStatus'
import SharePopover from './SharePopover'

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
      {/* A controlled `open` disables the Popover's own `useClick`, so the bell
          carries the toggle itself. Outside click and Esc still close it.
          No tooltip: it stays up under the open panel while the pointer rests here. */}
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
  const queryClient = useQueryClient()
  const user = useAuthStore((state) => state.profile)
  const profileId = useAuthStore(selectCallerUserId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const [fadeIn] = useFadeAfterFirstSync()
  const themePreference = useThemeStore((state) => state.preference)
  const setThemePreference = useThemeStore((state) => state.setPreference)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const metadata = useStore((state) => state.settings.metadata)
  const [isShareOpen, setShareOpen] = useState(false)
  const [isQrPresentOpen, setQrPresentOpen] = useState(false)
  const [isNotificationsOpen, setNotificationsOpen] = useState(false)
  const shareButtonRef = useRef<HTMLButtonElement>(null)
  const { copy } = useCopyToClipboard({ successMessage: 'Link copied!' })

  const openNotifications = useCallback(() => setNotificationsOpen(true), [])
  const openShare = useCallback(() => setShareOpen(true), [])
  const settings = useSettingsOpener({ hashIntake: { notifications: openNotifications } })

  const isOwner = isDocumentOwner(metadata, profileId)
  const generalAccess = resolveGeneralAccess(metadata)
  const effectiveRole = resolveEffectiveRole(metadata, profileId)
  const canManageAccess =
    Boolean(metadata?.documentId && metadata?.ownerId) && canManageDocumentAccess(effectiveRole)
  const isPublic = generalAccess !== 'invite'
  const shareUrl = padUrl.link({ kind: 'document' })
  const documentTitle = plainTitle(metadata?.title || '') || 'Untitled'

  const showQuickInviteCopy =
    generalAccess === 'invite' && canManageAccess && Boolean(metadata?.documentId)

  const handleQuickCopyInviteLink = () => {
    void copyOrCreateDocumentInviteLink(queryClient, {
      documentId: metadata?.documentId,
      generalAccess
    })
  }

  return (
    <>
      {/* Header bar; `border-b` is the sole line under the title row (toolbar uses `border-b` only, no `border-t` — see EditorToolbar). */}
      <header
        className={twMerge(
          'border-base-300 bg-base-100 relative z-30 flex h-14 w-full shrink-0 items-center border-b px-3',
          fadeIn && 'motion-safe:animate-[doc-region-in_220ms_ease-out_both]'
        )}>
        {/* Left section: Logo + Document info */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {/* Logo */}
          <Link
            href="/"
            className="rounded-field focus-visible:ring-primary shrink-0 focus-visible:ring-2 focus-visible:outline-none"
            aria-label="docs.plus home">
            <DocsPlusIcon size={34} />
          </Link>

          {/* Document title + sync status */}
          <div className="flex min-w-0 items-center gap-2">
            <DocTitle />
            <ProviderSyncStatus />
            <FilterBar displayResetButton={true} />
          </div>

          <PrivateIndicator onClick={isOwner ? openShare : undefined} />
          <ReadOnlyIndicator onClick={isOwner ? openShare : undefined} />
        </div>

        {/* Right section: Actions */}
        <div className="flex shrink-0 items-center gap-3">
          {/* Present users */}
          {isAuthServiceAvailable && <PresentUsers />}

          {/* Split Share ▾ button */}
          <div className="join">
            <Popover placement="bottom-end" open={isShareOpen} onOpenChange={setShareOpen}>
              <shareOpenRequest.Listener />
              <PopoverTrigger asChild>
                <Button
                  ref={shareButtonRef}
                  variant="primary"
                  btnStyle={isSignedIn ? 'outline' : undefined}
                  startIcon={Icons.share}
                  className="join-item"
                  onClick={() => setShareOpen((prev) => !prev)}>
                  Share
                </Button>
              </PopoverTrigger>
              <PopoverContent className={twMerge(popoverPanelClassName, 'w-[28rem]')}>
                <SharePopover
                  onClose={() => setShareOpen(false)}
                  onPresentQr={() => setQrPresentOpen(true)}
                />
              </PopoverContent>
            </Popover>

            <DropdownMenu
              placement="bottom-end"
              trigger={({ ref, getProps }) => (
                <Button
                  ref={ref}
                  variant="primary"
                  btnStyle={isSignedIn ? 'outline' : undefined}
                  className="join-item px-2"
                  aria-label="More share options"
                  {...getProps()}>
                  <Icons.chevronDown size={16} aria-hidden />
                </Button>
              )}>
              <MenuItem onClick={() => copy(shareUrl)}>
                <ContextMenuRow icon={<Icons.copy size={16} />}>Copy link</ContextMenuRow>
              </MenuItem>
              {showQuickInviteCopy ? (
                <MenuItem onClick={handleQuickCopyInviteLink}>
                  <ContextMenuRow icon={<Icons.link size={16} />}>Copy invite link</ContextMenuRow>
                </MenuItem>
              ) : null}
              {isPublic ? (
                <MenuItem onClick={() => setQrPresentOpen(true)}>
                  <ContextMenuRow icon={<Icons.qrCode size={16} />}>Show QR code</ContextMenuRow>
                </MenuItem>
              ) : null}
            </DropdownMenu>
          </div>

          {/* History is readable without a session. */}
          <Button
            variant="ghost"
            shape="circle"
            onClick={() => (window.location.hash = 'history')}
            tooltip="History"
            tooltipPlacement="bottom"
            aria-label="History">
            <Icons.history size={20} className="text-base-content/70" />
          </Button>

          {/* Notifications - authenticated users only */}
          {isAuthServiceAvailable && isSignedIn && (
            <DesktopNotificationBell
              open={isNotificationsOpen}
              onOpenChange={setNotificationsOpen}
            />
          )}

          {/* Profile / Sign in */}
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
                  {/* A signed-out reader cannot open Settings, so the theme
                      choice would be unreachable. Cycles light, dark, system. */}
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
                  <Button variant="neutral" onClick={() => openInlineSignInDialog()}>
                    Sign in
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </header>

      {/* Full-screen QR dialog hosted in PadTitle so closing SharePopover or quick menu never unmounts it. */}
      {isPublic ? (
        <PresentQrCodeDialog
          open={isQrPresentOpen}
          onOpenChange={setQrPresentOpen}
          value={shareUrl}
          title={documentTitle}
          returnFocusRef={shareButtonRef}
        />
      ) : null}

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default PadTitle
