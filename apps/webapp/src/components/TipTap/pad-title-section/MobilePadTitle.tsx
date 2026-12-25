import {
  notificationBellAriaLabel,
  NotificationBellBadge
} from '@components/notificationPanel/components/NotificationBellBadge'
import { useFadeAfterFirstSync } from '@components/pages/document/hooks/useFadeAfterFirstSync'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import { indicatorDotClassName } from '@components/TipTap/toolbar/indicatorDot'
import ToolbarButton from '@components/TipTap/toolbar/ToolbarButton'
import { useUndoRedoState } from '@components/TipTap/toolbar/useUndoRedoState'
import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { MenuArrow } from '@components/ui/MenuArrow'
import { ModalDrawerOpener } from '@components/ui/ModalDrawer'
import { useShareQueryArrival } from '@hooks/useShareQueryArrival'
import { Icons } from '@icons'
import { useNotificationCounts } from '@services/notifications'
import {
  selectDocumentId,
  selectInProgressBookmarkCount,
  selectIsSignedIn,
  useAuthStore,
  useChatStore,
  useSheetStore,
  useStore,
  withInProgressBookmarks
} from '@stores'
import type { Editor } from '@tiptap/core'
import {
  formatGeneralAccessShortLabel,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { releasePadEditMode } from '@utils/releasePadEditMode'
import { plainTitle } from '@utils/titleWrite'
import { twMerge } from '@utils/twMerge'
import React, { useCallback, useRef, useState } from 'react'

import {
  openRequestAccessDialog,
  resolveInPadAccessRequestState
} from './components/RequestAccessDialog'
import FilterBar from './FilterBar'
import ProviderSyncStatus from './ProviderSyncStatus'
import { getGeneralAccessIcon } from './utils/shareConfig'

interface UserProfileButtonProps {
  user: {
    id?: string
    avatar_updated_at?: string | null
    avatar_url?: string | null
  } | null
  isSignedIn: boolean
  onProfileClick: () => void
}

interface UndoRedoButtonsProps {
  editor: Editor | null
  className?: string
}

const EditableToggle = ({ isEditable, onDone }: { isEditable: boolean; onDone: () => void }) => {
  const user = useAuthStore((state) => state.profile)
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)
  // The drawer holds the Bookmarks button, so its dot shows here before the drawer opens.
  const showBookmarksDot = !!user && inProgressBookmarks > 0

  if (isEditable) {
    return (
      <ToolbarButton
        onPress={onDone}
        aria-label="Done editing"
        className="text-primary touch-manipulation"
        size="sm">
        <Icons.check size={20} className="stroke-[1.75]" />
      </ToolbarButton>
    )
  }

  return (
    <ModalDrawerOpener
      modalId="mobile_left_side_panel"
      ariaLabel={withInProgressBookmarks('Open menu', showBookmarksDot ? inProgressBookmarks : 0)}
      className="btn btn-ghost btn-square btn-sm relative touch-manipulation">
      <Icons.menu size={20} className="text-base-content/70 stroke-[1.75]" />
      {showBookmarksDot && (
        <span
          data-testid="bookmarks-in-progress-indicator-menu"
          className={indicatorDotClassName('ring-base-100')}
          aria-hidden
        />
      )}
    </ModalDrawerOpener>
  )
}

const UserProfileButton = ({ user, isSignedIn, onProfileClick }: UserProfileButtonProps) => {
  if (user) {
    return (
      <Button
        variant="ghost"
        shape="circle"
        size="sm"
        className="border-0 p-0"
        onClick={onProfileClick}
        aria-label="Profile"
        tooltip="Profile"
        tooltipPlacement="bottom">
        <Avatar face={user} clickable={false} size="sm" className="pointer-events-none" />
      </Button>
    )
  }

  // The session lands before the profile, so hold the avatar slot rather than show Sign in.
  if (isSignedIn) return <div className="skeleton size-8 shrink-0 rounded-full" aria-hidden />

  return (
    <Button variant="neutral" size="sm" onClick={onProfileClick}>
      Sign in
    </Button>
  )
}

const openNotificationsSheet = () => useSheetStore.getState().openSheet('notifications')

const NotificationButton = () => {
  const workspaceId = useStore(selectDocumentId)
  const { workspace } = useNotificationCounts({ workspaceId, mode: 'realtime' })

  return (
    <Button
      variant="ghost"
      size="sm"
      shape="square"
      className="relative"
      onClick={openNotificationsSheet}
      aria-label={notificationBellAriaLabel(workspace.direct, workspace.passive)}
      tooltip="Notifications"
      tooltipPlacement="bottom">
      <Icons.notifications
        size={20}
        className="text-base-content/70 stroke-[1.75]"
        aria-hidden="true"
      />
      <NotificationBellBadge
        direct={workspace.direct}
        passive={workspace.passive}
        size="xs"
        badgeClassName="absolute -top-0.5 -right-0.5"
        dotClassName="absolute top-0.5 right-0.5"
      />
    </Button>
  )
}

const UndoRedoButtons = ({ editor, className }: UndoRedoButtonsProps) => {
  const { canUndo, canRedo } = useUndoRedoState(editor)

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <ToolbarButton
        onPress={() => editor?.commands.undo()}
        disabled={!canUndo}
        aria-label="Undo"
        className="touch-manipulation"
        size="sm">
        <Icons.undo size={20} className="stroke-[1.75]" />
      </ToolbarButton>
      <ToolbarButton
        onPress={() => editor?.commands.redo()}
        disabled={!canRedo}
        aria-label="Redo"
        className="touch-manipulation"
        size="sm">
        <Icons.redo size={20} className="stroke-[1.75]" />
      </ToolbarButton>
    </div>
  )
}

const MobilePadTitle = () => {
  const user = useAuthStore((state) => state.profile)
  const isEditable = useStore((state) => state.settings.editor.isEditable)
  const editor = useStore((state) => state.settings.editor.instance)
  const metadata = useStore((state) => state.settings.metadata)
  const isKeyboardOpen = useStore((state) => state.isKeyboardOpen)
  const profileId = useAuthStore(selectCallerUserId)
  const isOwner = useStore((state) => isDocumentOwner(state.settings.metadata, profileId))
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const effectiveRole = useStore((state) =>
    resolveEffectiveRole(state.settings.metadata, profileId)
  )
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const editRequestState = resolveInPadAccessRequestState({
    metadata,
    isSignedIn,
    effectiveRole,
    targetRole: 'edit'
  })
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const [fadeIn] = useFadeAfterFirstSync()
  // The read↔edit crossfade plays from the first mode swap on, never on mount. At the
  // S0→S1 swap the S0 header already sits here, so a fade would blink it.
  const [initialEditable] = useState(isEditable)
  const [crossfade, setCrossfade] = useState(false)
  if (!crossfade && isEditable !== initialEditable) setCrossfade(true)
  // Settings is navigation, not a typing continuation — drop the keyboard before the takeover.
  const dropKeyboard = useCallback(() => {
    if (isKeyboardOpen) {
      setTimeout(() => useStore.getState().settings.editor.instance?.view.dom.blur(), 50)
    }
  }, [isKeyboardOpen])
  const settings = useSettingsOpener({
    hashIntake: { notifications: openNotificationsSheet },
    beforeOpen: dropKeyboard
  })

  // Set by "Done" so focus lands on the title (not <body>) once the read cluster remounts.
  const focusTitleAfterExitRef = useRef(false)

  // iOS never focuses a tapped button, and the sheet returns focus to what holds it now.
  const handleTitleClick = (button: HTMLButtonElement) => {
    button.focus({ preventScroll: true })
    useSheetStore.getState().openSheet('documentActions')
  }

  // Unlike the sheet path, "Done" releases edit mode unconditionally (iOS can still have the keyboard
  // up before `isKeyboardOpen` flips) and re-homes focus to the title.
  const exitEditMode = useCallback(() => {
    focusTitleAfterExitRef.current = true
    releasePadEditMode()
  }, [])

  const handleOpenShare = useCallback(() => {
    dropKeyboard()
    useSheetStore.getState().openSheet('share')
  }, [dropKeyboard])

  useShareQueryArrival(handleOpenShare)

  const accessSubstrip =
    generalAccess !== 'edit'
      ? {
          icon: getGeneralAccessIcon(generalAccess),
          label: formatGeneralAccessShortLabel(generalAccess)
        }
      : null

  return (
    <>
      {/* Opacity only — no transforms next to the sticky/visualViewport machinery. */}
      <header
        className={twMerge(
          'bg-base-100 sticky top-0 left-0 z-30 w-full',
          fadeIn && 'motion-safe:animate-[doc-content-in_220ms_ease-out_both]'
        )}>
        <div className="border-base-300 flex min-h-12 w-full flex-col border-b px-2 py-2">
          <div className="flex w-full items-center justify-between gap-2">
            {/* Keyed so the read↔edit control swap crossfades (opacity only:
                the sticky header rides the visualViewport machinery) */}
            <div
              key={isEditable ? 'edit' : 'read'}
              className={twMerge(
                'flex min-w-0 flex-1 items-center gap-1',
                crossfade && 'motion-safe:animate-[doc-content-in_120ms_ease-out_both]'
              )}>
              <EditableToggle isEditable={isEditable} onDone={exitEditMode} />

              {isEditable ? (
                <UndoRedoButtons editor={editor ?? null} className="ml-2" />
              ) : (
                <button
                  type="button"
                  ref={(el) => {
                    if (el && focusTitleAfterExitRef.current) {
                      focusTitleAfterExitRef.current = false
                      el.focus()
                    }
                  }}
                  className="focus-visible:ring-primary rounded-field flex h-8 min-w-0 items-center gap-1 px-1 text-lg font-semibold focus-visible:ring-2 focus-visible:outline-none"
                  aria-haspopup="dialog"
                  data-testid="mobile-pad-title"
                  onClick={(event) => handleTitleClick(event.currentTarget)}>
                  <span className="truncate">
                    {plainTitle(metadata?.title || '') || 'Untitled'}
                  </span>
                  <MenuArrow />
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <ProviderSyncStatus compact />
              {/* Direction C P5: 32x32 btn-sm keeps 360px titles unclipped beside Bell / Sign in. */}
              <Button
                variant="ghost"
                size="sm"
                shape="square"
                className="text-base-content/70 hover:text-base-content touch-manipulation"
                onClick={handleOpenShare}
                aria-label="Share document">
                <Icons.share size={20} className="stroke-[1.75]" aria-hidden />
              </Button>
              {isAuthServiceAvailable && isSignedIn && <NotificationButton />}
              <UserProfileButton
                user={user}
                isSignedIn={isSignedIn}
                onProfileClick={user ? () => settings.open() : () => openInlineSignInDialog()}
              />
            </div>
          </div>

          <div className="w-full">
            <FilterBar displayResetButton />
          </div>
        </div>

        {/* Conditional 40px status substrip inside .mobilePadTitleShell (observed by ChatPane). */}
        {accessSubstrip ? (
          <div
            data-testid="mobile-access-substrip"
            className="border-base-300 bg-base-100 flex h-10 w-full items-center border-b px-3">
            {isOwner ? (
              <button
                type="button"
                onClick={handleOpenShare}
                className="text-base-content/70 hover:text-base-content focus-visible:ring-primary rounded-field flex h-full w-full items-center justify-between gap-2 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none">
                <span className="flex items-center gap-1.5">
                  <accessSubstrip.icon size={14} aria-hidden />
                  <span>{accessSubstrip.label}</span>
                </span>
                <span className="font-semibold text-[var(--primary-ink)]">Manage</span>
              </button>
            ) : (
              <div className="flex h-full w-full items-center justify-between gap-2 text-xs font-medium">
                <span className="text-base-content/70 flex items-center gap-1.5">
                  <accessSubstrip.icon size={14} aria-hidden />
                  <span>{accessSubstrip.label}</span>
                </span>
                {editRequestState === 'available' ? (
                  <button
                    type="button"
                    onClick={() =>
                      openRequestAccessDialog({
                        slug: metadata.slug,
                        documentId: metadata.documentId,
                        requestedRole: 'edit'
                      })
                    }
                    className="focus-visible:ring-primary rounded-field shrink-0 font-semibold text-[var(--primary-ink)] focus-visible:ring-2 focus-visible:outline-none">
                    Request edit access
                  </button>
                ) : editRequestState === 'pending' ? (
                  <span className="text-base-content/60 shrink-0">Request sent</span>
                ) : editRequestState === 'cooldown' ? (
                  <span className="text-base-content/50 shrink-0 font-normal">
                    Request declined
                  </span>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </header>

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default MobilePadTitle
