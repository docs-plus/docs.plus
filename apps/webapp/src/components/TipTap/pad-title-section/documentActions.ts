import { isVisitor } from '@components/auth/isVisitor'
import { copyDocumentAsRichText } from '@components/pages/document/hooks/useCopyDocumentToClipboard'
import * as toast from '@components/toast'
import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'
import { Icons } from '@icons'
import {
  canDesktopEditorBeEditable,
  enterFullReadMode,
  exitFullReadMode,
  selectDesktopEditorEditable,
  selectIsDesktopViewingMode,
  setDesktopPadMode
} from '@services/desktopReadingMode'
import { EXPORT_FORMATS } from '@services/documentOperations/exportFormats'
import { headingChat } from '@services/headingChat'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import { padUrl } from '@services/padUrl'
import { useStore, type Workspace } from '@stores'
import type { QueryClient } from '@tanstack/react-query'
import { copyToClipboard } from '@utils/clipboard'
import {
  canEditDocumentMetadata,
  canFavoriteDocument,
  canManageDocumentAccess,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCanDuplicate,
  selectDocumentEditingLocked,
  selectExportBlocked
} from '@utils/documentAccessPolicy'
import { plainTitle } from '@utils/plainTitle'
import { printPadDocument } from '@utils/printDocument'
import { isProviderDisconnected } from '@utils/providerCollabStatus'
import { type ShortcutChord, SHORTCUTS } from '@utils/shortcuts'
import { createElement } from 'react'
import type { IconType } from 'react-icons'

export type DocumentActionGroup = 1 | 2 | 3 | 4 | 5
export type DocumentActionSurface = 'titleMenu' | 'commandJump'

export interface DocumentActionItem {
  id: string
  group: DocumentActionGroup
  label: string
  /** Optional CommandJump-specific label (e.g. "Download as Word (.docx)"). */
  commandLabel?: string
  /** Optional subtle trailing extension hint in submenus (e.g. ".docx"). */
  hint?: string
  icon: IconType
  variant?: 'default' | 'danger'
  /** Extra ink for the icon, such as the filled star of a favorite. */
  iconClassName?: string
  /** Surfaces where this action appears. Defaults to both `titleMenu` and `commandJump`. */
  surfaces?: readonly DocumentActionSurface[]
  /** When true, included in CommandJump's compact empty-query `This document` preview. */
  featuredInCommandJump?: boolean
  /** When defined, renders as `menuitemcheckbox` in `Title ▾`. */
  checked?: boolean
  disabled?: boolean
  shortcut?: ShortcutChord
  keywords?: readonly string[]
  /** Nested submenu children (`DropdownSubmenu` in `Title ▾`; flattened in `CommandJump`). */
  children?: readonly DocumentActionItem[]
  /** The clipboard and the save picker need the tap itself, so a host cannot delay `run`. */
  needsTap?: boolean
  run?: () => void
}

export interface BuildDocumentActionsContext {
  surface: DocumentActionSurface
  settings: Workspace
  callerUserId?: string
  isMobile: boolean
  /** The folded desktop header and the phone header hide Details and Version history. */
  headerCollapsed?: boolean
  /** The phone renames in a dialog. Without it, Rename focuses the desktop header title. */
  onRename?: () => void
  queryClient?: QueryClient
  isFavorite: boolean
  favoriteDisabled?: boolean
  onToggleFavorite: () => void
  isFollowing: boolean
  canToggleFollow: boolean
  onToggleFollow: () => void
}

/**
 * Opens the house `ConfirmDialog` (`size="sm"`, Cancel left, Move to trash right) and runs
 * immediate server `DELETE /documents/:id` (Approved Decision #5 — no fragile on-pad Undo).
 */
function openMoveToTrashConfirm(args: { documentId: string; title?: string }): void {
  const cleanTitle = plainTitle(args.title || '').trim()
  openConfirmDialog({
    title: cleanTitle
      ? createElement('span', null, 'Move ', createElement('bdi', null, cleanTitle), ' to trash?')
      : 'Move document to trash?',
    body: 'Collaborators will lose access right away. You can restore it from Trash in Settings for 30 days.',
    confirmLabel: 'Move to trash',
    tone: 'danger',
    waitForConfirm: true,
    onConfirm: async () => {
      const { documentOperations } = await import('@services/documentOperations').catch((error) => {
        toast.Error('Couldn’t move document to trash')
        throw error
      })
      const ok = await documentOperations.softDelete({ documentId: args.documentId })
      if (!ok) {
        throw new Error('Couldn’t move document to trash')
      }
      // Server publishes `{ type: 'deleted', state: true }` which runs `exitSealed('/')`
      // immediately on connected sockets; fallback redirect covers offline/lagging sockets.
      window.setTimeout(() => {
        window.location.assign('/')
      }, 400)
    }
  })
}

const EXPORT_SYNC_WAIT_MS = 2_000

/**
 * Waits briefly for pending local Yjs updates to reach the WS room before export.
 * Resolves right away when already synced, disconnected, or after `timeoutMs`.
 */
export function waitForProviderSync(
  provider:
    | {
        hasUnsyncedChanges?: boolean
        unsyncedChanges?: number
        on?: (event: string, listener: (payload?: { number?: number }) => void) => void
        off?: (event: string, listener: (payload?: { number?: number }) => void) => void
      }
    | null
    | undefined,
  providerStatus: Workspace['providerStatus'] | undefined,
  timeoutMs = EXPORT_SYNC_WAIT_MS
): Promise<void> {
  if (!provider) return Promise.resolve()
  const hasPending =
    Boolean(provider.hasUnsyncedChanges) ||
    (typeof provider.unsyncedChanges === 'number' && provider.unsyncedChanges > 0)
  if (!hasPending) return Promise.resolve()
  if (providerStatus && isProviderDisconnected(providerStatus)) return Promise.resolve()
  if (typeof provider.on !== 'function' || typeof provider.off !== 'function') {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      provider.off?.('unsyncedChanges', onUnsyncedChanges)
      provider.off?.('disconnect', finish)
      provider.off?.('destroy', finish)
      resolve()
    }
    const onUnsyncedChanges = (payload?: { number?: number }) => {
      if (
        payload?.number === 0 ||
        (!provider.hasUnsyncedChanges && (provider.unsyncedChanges ?? 0) === 0)
      ) {
        finish()
      }
    }
    const timer = setTimeout(finish, Math.max(0, timeoutMs))
    provider.on?.('unsyncedChanges', onUnsyncedChanges)
    provider.on?.('disconnect', finish)
    provider.on?.('destroy', finish)
    if (!provider.hasUnsyncedChanges && (provider.unsyncedChanges ?? 0) === 0) {
      finish()
    }
  })
}

const isForSurface = (item: DocumentActionItem, surface: DocumentActionSurface): boolean =>
  !item.surfaces || item.surfaces.includes(surface)

/** Focuses the desktop `DocTitle` inline editor and selects its text for immediate renaming. */
function focusDocTitle(): void {
  if (typeof document === 'undefined') return
  const el = document.querySelector<HTMLElement>('[data-pad-title-input]')
  if (!el || el.getAttribute('contenteditable') !== 'true') return
  el.focus()
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(el)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * The one list of document actions for the title menu, the phone sheet and Command jump.
 * Mutations load inside `run()`, so Home stays small. `run` reads the live editor (#781).
 */
export function buildDocumentActions(ctx: BuildDocumentActionsContext): DocumentActionItem[] {
  const { surface, settings, callerUserId, isMobile, queryClient } = ctx
  const metadata = settings.metadata
  const documentId = metadata?.documentId ?? ''
  const rawTitle = metadata?.title || ''
  const cleanTitle = plainTitle(rawTitle) || metadata?.slug || 'Untitled'
  const editor = settings.editor.instance
  const hasEditor = Boolean(editor && !editor.isDestroyed)
  const isAuthServiceAvailable = Boolean(settings.isAuthServiceAvailable)
  const isOwner = isDocumentOwner(metadata, callerUserId)
  const canRename = canEditDocumentMetadata(metadata, callerUserId)
  const canFavorite = canFavoriteDocument(settings, callerUserId)
  const canFollow = Boolean(isAuthServiceAvailable && callerUserId && documentId)
  const canDuplicate = Boolean(documentId) && selectCanDuplicate(settings, callerUserId)
  const exportBlocked = selectExportBlocked(settings, callerUserId)
  const editingLocked = selectDocumentEditingLocked(settings, callerUserId)
  const canEditBody = selectDesktopEditorEditable(settings, callerUserId)
  const generalAccess = resolveGeneralAccess(metadata)
  const effectiveRole = resolveEffectiveRole(metadata, callerUserId, settings.authorizedScope)
  const canManageAccess =
    Boolean(documentId && metadata?.ownerId) && canManageDocumentAccess(effectiveRole)
  const canExport = hasEditor && Boolean(rawTitle || !editor?.isEmpty)
  const isViewing = !isMobile && selectIsDesktopViewingMode(settings, callerUserId)
  const isFullRead = !isMobile && Boolean(settings.fullRead)
  const { isFavorite, isFollowing } = ctx

  // The header has its own buttons for both, unless it is folded.
  const headerSurfaces: readonly DocumentActionSurface[] | undefined = ctx.headerCollapsed
    ? undefined
    : ['commandJump']

  const all: DocumentActionItem[] = []

  // Group 1 — Identity & subscriptions
  if (canRename && (ctx.onRename || !isMobile) && !isFullRead) {
    all.push({
      id: 'rename',
      group: 1,
      label: 'Rename',
      icon: Icons.pencilLine,
      keywords: ['rename', 'title', 'name', 'document'],
      run:
        ctx.onRename ??
        (() => {
          window.setTimeout(focusDocTitle, 0)
        })
    })
  }

  if (canFavorite && callerUserId) {
    all.push({
      id: 'favorite',
      group: 1,
      label: 'Favorite',
      commandLabel: isFavorite ? 'Remove from favorites' : 'Favorite',
      icon: Icons.star,
      checked: isFavorite,
      disabled: ctx.favoriteDisabled,
      iconClassName: isFavorite ? 'text-accent fill-accent' : undefined,
      keywords: ['favorite', 'unfavorite', 'star', 'pin'],
      run: ctx.onToggleFavorite
    })
  }

  if (canFollow) {
    all.push({
      id: 'follow',
      group: 1,
      label: 'Follow changes',
      commandLabel: isFollowing ? 'Unfollow changes' : 'Follow changes',
      icon: isFollowing ? Icons.notificationsActive : Icons.notifications,
      checked: isFollowing,
      disabled: !ctx.canToggleFollow,
      keywords: ['follow', 'unfollow', 'notify', 'notifications', 'changes', 'digest', 'subscribe'],
      run: ctx.onToggleFollow
    })
  }

  if (canOpenPadSurface('documentSettings')) {
    all.push({
      id: 'details',
      group: 2,
      label: 'Details',
      icon: Icons.info,
      surfaces: headerSurfaces,
      featuredInCommandJump: true,
      keywords: ['details', 'info', 'about', 'people', 'metadata', 'settings', 'document settings'],
      run: () => {
        openPadSurface('documentSettings')
      }
    })
  }

  // Group 2 — Document details & version history
  if (documentId) {
    all.push({
      id: 'version-history',
      group: 2,
      label: 'Version history',
      icon: Icons.history,
      surfaces: headerSurfaces,
      featuredInCommandJump: true,
      keywords: ['history', 'version', 'versions', 'revisions', 'restore'],
      run: () => {
        window.location.hash = 'history'
      }
    })
  }

  // Group 3 — File & clipboard operations
  if (canDuplicate) {
    all.push({
      id: 'make-a-copy',
      group: 3,
      label: 'Make a copy',
      icon: Icons.copy,
      featuredInCommandJump: true,
      keywords: ['duplicate', 'copy', 'clone', 'make a copy'],
      run: () => {
        void import('@services/documentOperations').then(({ documentOperations }) =>
          documentOperations.duplicate({
            documentId,
            name: cleanTitle,
            userId: callerUserId,
            queryClient,
            openInNewTab: true
          })
        )
      }
    })
  }

  if (hasEditor && !exportBlocked) {
    all.push({
      id: 'download',
      group: 3,
      label: 'Download',
      icon: Icons.download,
      disabled: !canExport,
      keywords: ['download', 'export', 'word', 'markdown', 'opendocument'],
      children: EXPORT_FORMATS.map((entry) => ({
        id: `download-${entry.format}`,
        group: 3,
        label: entry.label,
        commandLabel: `Download as ${entry.label} (${entry.hint})`,
        hint: entry.hint,
        icon: entry.icon,
        disabled: !canExport,
        keywords: entry.keywords,
        // A visitor's download only opens sign-in, which must wait for the host to close.
        needsTap: !isVisitor(),
        run: () => {
          void import('@services/documentOperations').then(({ documentOperations }) =>
            documentOperations.exportDocument({
              documentId,
              documentTitle: rawTitle,
              format: entry.format,
              beforeFetch: () => {
                const { hocuspocusProvider, providerStatus } = useStore.getState().settings
                return waitForProviderSync(hocuspocusProvider, providerStatus)
              }
            })
          )
        }
      }))
    })
  }

  if (hasEditor && canEditBody) {
    all.push({
      id: 'replace-with-file',
      group: 3,
      label: 'Replace with a file…',
      icon: Icons.upload,
      keywords: ['replace', 'import', 'upload', 'file', 'docx', 'markdown', 'word'],
      run: () => {
        if (!canDesktopEditorBeEditable()) return
        headingChat.setLayout('reveal-document', {
          afterReveal: () => {
            void import('@components/TipTap/toolbar/desktop/ReplaceDocumentModal').then(
              ({ openReplaceDocumentModal }) => openReplaceDocumentModal()
            )
          }
        })
      }
    })
  }

  if (hasEditor && !exportBlocked) {
    all.push({
      id: 'copy-rich-text',
      group: 3,
      label: 'Copy as rich text',
      icon: Icons.clipboard,
      keywords: ['copy', 'clipboard', 'rich text', 'html', 'copy document'],
      needsTap: true,
      run: () => {
        const liveEditor = useStore.getState().settings.editor.instance
        void copyDocumentAsRichText(liveEditor, { notifySuccess: true })
      }
    })

    all.push({
      id: 'print',
      group: 3,
      label: 'Print',
      icon: Icons.print,
      shortcut: SHORTCUTS.print,
      keywords: ['print', 'pdf', 'save as pdf'],
      run: () => {
        window.setTimeout(() => void printPadDocument(), 100)
      }
    })
  }

  // Group 4 — Personal reading modes (desktop only)
  if (!isMobile && !editingLocked && !isFullRead && (hasEditor || isViewing)) {
    all.push({
      id: isViewing ? 'pad-mode-editing' : 'pad-mode-viewing',
      group: 4,
      label: isViewing ? 'Switch to Editing mode' : 'Switch to Viewing mode',
      icon: isViewing ? Icons.pencil : Icons.bookOpen,
      // The toolbar's Editing menu is its home in the header area.
      surfaces: ['commandJump'],
      featuredInCommandJump: true,
      shortcut: isViewing ? SHORTCUTS.editingMode : SHORTCUTS.viewingMode,
      keywords: isViewing
        ? ['edit', 'editing', 'write', 'typing', 'mode', 'viewing', 'read']
        : ['view', 'viewing', 'read', 'reading', 'lock', 'mode', 'typing'],
      run: () => {
        headingChat.setLayout('reveal-document', {
          afterReveal: () => setDesktopPadMode(isViewing ? 'editing' : 'viewing')
        })
      }
    })
  }

  if (!isMobile && (hasEditor || isFullRead)) {
    all.push({
      id: isFullRead ? 'exit-full-read' : 'read-full-screen',
      group: 4,
      label: isFullRead ? 'Exit full screen' : 'Read full screen',
      icon: isFullRead ? Icons.minimize2 : Icons.fullscreen,
      keywords: isFullRead
        ? ['exit', 'leave', 'full screen', 'fullscreen', 'read', 'reading']
        : ['full screen', 'fullscreen', 'read', 'reading', 'present', 'large text', 'sections'],
      run: () => {
        if (isFullRead) exitFullReadMode()
        else enterFullReadMode()
      }
    })
  }

  // Share actions — CommandJump-only (owned by ShareSplitButton ▾ on the header; zero duplicates in Title ▾)
  if (documentId) {
    all.push({
      id: 'copy-link',
      group: 3,
      label: 'Copy link',
      icon: Icons.copy,
      surfaces: ['commandJump'],
      keywords: ['share', 'link', 'url', 'copy'],
      needsTap: true,
      run: () => {
        const url = padUrl.link({ kind: 'document' })
        // copyToClipboard resolves false on failure; it does not reject.
        void copyToClipboard(url).then((copied) =>
          copied ? toast.Success('Link copied!') : toast.Error('Couldn’t copy link')
        )
      }
    })

    if (generalAccess === 'invite' && canManageAccess && queryClient) {
      all.push({
        id: 'copy-invite-link',
        group: 3,
        label: 'Copy invite link',
        icon: Icons.link,
        surfaces: ['commandJump'],
        keywords: ['share', 'invite', 'link', 'url', 'copy'],
        needsTap: true,
        run: () => {
          void import('./hooks/useDocumentInvites').then(({ copyOrCreateDocumentInviteLink }) =>
            copyOrCreateDocumentInviteLink(queryClient, {
              documentId,
              generalAccess
            })
          )
        }
      })
    }

    if (canOpenPadSurface('presentQr')) {
      all.push({
        id: 'show-qr-code',
        group: 3,
        label: 'Show QR code',
        icon: Icons.qrCode,
        surfaces: ['commandJump'],
        keywords: ['qr', 'qr code', 'present', 'scan', 'phone', 'share'],
        run: () => {
          openPadSurface('presentQr')
        }
      })
    }
  }

  // Group 5 — Destructive (owner-only on persisted owned documents)
  if (isOwner && documentId) {
    all.push({
      id: 'move-to-trash',
      group: 5,
      label: 'Move to trash',
      icon: Icons.trash,
      variant: 'danger',
      keywords: ['trash', 'delete', 'remove', 'move to trash'],
      run: () => {
        openMoveToTrashConfirm({ documentId, title: rawTitle })
      }
    })
  }

  return all.filter((item) => isForSurface(item, surface))
}

/**
 * Flattens submenu groups (such as `Download ›`) into flat rows for `CommandJump`.
 */
export function flattenDocumentActions(
  actions: readonly DocumentActionItem[]
): DocumentActionItem[] {
  const flat: DocumentActionItem[] = []
  for (const action of actions) {
    if (action.children?.length) {
      for (const child of action.children) {
        if (!child.disabled) flat.push(child)
      }
    } else if (!action.disabled) {
      flat.push(action)
    }
  }
  return flat
}
