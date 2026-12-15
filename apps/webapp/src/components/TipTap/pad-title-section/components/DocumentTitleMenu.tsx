import {
  documentFavoriteKey,
  readCachedDocumentFavorite
} from '@components/settings/documentsQueryKey'
import { useOwnerDocuments } from '@components/settings/hooks/useOwnerDocuments'
import { ContextMenuDivider, ContextMenuRow, MenuItem } from '@components/ui/ContextMenu'
import { DropdownMenu, DropdownSubmenu, useDropdownMenuClose } from '@components/ui/DropdownMenu'
import { Tooltip } from '@components/ui/Tooltip'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { useDocumentFollow } from '@services/documentFollow'
import { documentOperations } from '@services/documentOperations'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { QueryClientContext, useQuery } from '@tanstack/react-query'
import { isDocumentOwner, selectCallerUserId } from '@utils/documentAccessPolicy'
import { ariaKeyShortcuts, formatShortcut } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import React, { Fragment, useContext, useState } from 'react'

import { buildDocumentActions, type DocumentActionItem } from '../documentActions'

const ICON_SIZE = 16

function DocumentTitleMenuItems() {
  const closeMenu = useDropdownMenuClose()
  const platform = useShortcutPlatform()
  const queryClient = useContext(QueryClientContext)
  const [favoritePending, setFavoritePending] = useState(false)

  // Leaf selectors only (no `(state) => state.settings`).
  const callerUserId = useAuthStore(selectCallerUserId)
  const documentId = useStore(selectDocumentId) ?? ''
  const metadata = useStore((state) => state.settings.metadata)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const workspaceJoin = useStore((state) => state.settings.workspaceJoin)
  // Subscribe to editability & mode fields so the open menu stays reactive.
  useStore((state) => state.settings.padMode)
  useStore((state) => state.settings.providerStatus)
  useStore((state) => state.settings.accessRemoved)
  useStore((state) => state.settings.authorizedScope)
  useStore((state) => state.settings.editor.instance)

  const isOwner = isDocumentOwner(metadata, callerUserId)
  const canFavorite = Boolean(
    isAuthServiceAvailable &&
    callerUserId &&
    documentId &&
    (isOwner || metadata?.storedGrantRole != null)
  )
  const canFollow = Boolean(isAuthServiceAvailable && callerUserId && documentId)

  // Warm the same owned/shared list query CommandJump uses so Favorite reflects server state
  // even before Settings → Documents has been opened in this session.
  const docsList = useOwnerDocuments(
    {
      userId: callerUserId ?? '',
      scope: isOwner ? 'owned' : 'shared',
      searchQuery: '',
      sortKey: isOwner ? 'lastOpenedAt_desc' : 'updatedAt_desc'
    },
    { enabled: canFavorite && Boolean(queryClient) }
  )

  const directFavorite = useQuery<boolean | undefined>({
    queryKey: documentFavoriteKey(callerUserId ?? '', documentId),
    queryFn: () => readCachedDocumentFavorite(queryClient, callerUserId, documentId),
    enabled: false
  })

  const listFavorite = docsList.data?.pages
    ?.flatMap((page) => page.docs)
    .find((doc) => doc.documentId === documentId)?.isFavorite
  const isFavorite =
    typeof directFavorite.data === 'boolean'
      ? directFavorite.data
      : typeof listFavorite === 'boolean'
        ? listFavorite
        : Boolean(readCachedDocumentFavorite(queryClient, callerUserId, documentId))

  const {
    following: isFollowing,
    canToggle: canToggleFollow,
    toggle: toggleFollow
  } = useDocumentFollow({
    documentId,
    userId: callerUserId,
    enabled: canFollow && workspaceJoin === 'joined'
  })

  const handleToggleFavorite = () => {
    if (!callerUserId || !documentId || favoritePending) return
    setFavoritePending(true)
    void documentOperations
      .toggleFavorite({
        queryClient,
        userId: callerUserId,
        documentId,
        favorite: !isFavorite
      })
      .finally(() => setFavoritePending(false))
  }

  const actions = buildDocumentActions({
    surface: 'titleMenu',
    settings: useStore.getState().settings,
    callerUserId,
    isMobile: false,
    queryClient,
    isFavorite,
    favoriteDisabled: favoritePending,
    onToggleFavorite: handleToggleFavorite,
    isFollowing,
    canToggleFollow: workspaceJoin === 'joined' && canToggleFollow,
    onToggleFollow: () => {
      void toggleFollow()
    }
  })

  const renderTrailing = (action: DocumentActionItem) => {
    if (action.checked) {
      return <Icons.check size={ICON_SIZE} className="text-primary" aria-hidden />
    }
    if (action.shortcut) {
      return (
        <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
          {formatShortcut(action.shortcut, platform)}
        </kbd>
      )
    }
    if (action.hint) {
      return (
        <span aria-hidden="true" className="text-base-content/60 font-mono text-xs">
          {action.hint}
        </span>
      )
    }
    return undefined
  }

  const renderAction = (action: DocumentActionItem) => {
    const Icon = action.icon
    const iconEl = (
      <Icon
        size={ICON_SIZE}
        aria-hidden
        className={
          action.id === 'favorite' && action.checked ? 'text-accent fill-accent' : undefined
        }
      />
    )

    if (action.children?.length) {
      return (
        <DropdownSubmenu
          key={action.id}
          label={action.label}
          icon={iconEl}
          disabled={action.disabled}>
          {action.children.map((child) => {
            const ChildIcon = child.icon
            return (
              <MenuItem
                key={child.id}
                disabled={child.disabled}
                onClick={() => {
                  closeMenu()
                  child.run?.()
                }}>
                <ContextMenuRow
                  icon={<ChildIcon size={ICON_SIZE} aria-hidden />}
                  disabled={child.disabled}
                  trailing={renderTrailing(child)}>
                  {child.label}
                </ContextMenuRow>
              </MenuItem>
            )
          })}
        </DropdownSubmenu>
      )
    }

    const isCheckbox = action.checked !== undefined
    return (
      <MenuItem
        key={action.id}
        role={isCheckbox ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={isCheckbox ? action.checked : undefined}
        aria-keyshortcuts={
          action.shortcut ? ariaKeyShortcuts(action.shortcut, platform) : undefined
        }
        disabled={action.disabled}
        onClick={() => {
          closeMenu()
          action.run?.()
        }}>
        <ContextMenuRow
          icon={iconEl}
          variant={action.variant}
          disabled={action.disabled}
          trailing={renderTrailing(action)}>
          {action.label}
        </ContextMenuRow>
      </MenuItem>
    )
  }

  return (
    <>
      {actions.map((action, index) => {
        const previous = actions[index - 1]
        const showDivider = previous != null && previous.group !== action.group
        return (
          <Fragment key={action.id}>
            {showDivider && <ContextMenuDivider />}
            {renderAction(action)}
          </Fragment>
        )
      })}
    </>
  )
}

/**
 * Desktop `Title ▾` document menu mounted beside `DocTitle` in `PadTitle`.
 * Shares its action list with `CommandJump` via `buildDocumentActions()`.
 */
export function DocumentTitleMenu({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)

  return (
    <DropdownMenu
      placement="bottom-start"
      onOpenChange={setOpen}
      className="min-w-[14rem]"
      trigger={({ ref, getProps }) => (
        <Tooltip title="Document actions" placement="bottom" open={open ? false : undefined}>
          <button
            ref={ref}
            type="button"
            data-testid="document-title-menu-trigger"
            aria-label="Document actions"
            {...getProps()}
            className={twMerge(
              'text-base-content/70 hover:bg-base-200 hover:text-base-content rounded-field focus-visible:ring-primary inline-flex size-7 shrink-0 cursor-pointer items-center justify-center transition-colors focus-visible:ring-2 focus-visible:outline-none',
              open && 'bg-base-200 text-base-content',
              className
            )}>
            <Icons.chevronDown
              size={15}
              aria-hidden
              className={twMerge('transition-transform duration-150', open && 'rotate-180')}
            />
          </button>
        </Tooltip>
      )}>
      <DocumentTitleMenuItems />
    </DropdownMenu>
  )
}

export default DocumentTitleMenu
