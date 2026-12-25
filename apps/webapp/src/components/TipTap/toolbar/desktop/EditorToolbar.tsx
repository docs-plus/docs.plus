import { BookmarkPanelSkeleton } from '@components/bookmarkPanel/components/BookmarkPanelSkeleton'
import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import ToolbarSkeleton from '@components/skeleton/ToolbarSkeleton'
import { PadPopoverSurfaceHost } from '@components/TipTap/PadPopoverSurfaceHost'
import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import { FoldedFocusReturn, FoldedPopoverAnchor } from '@components/ui/FoldedPopover'
import { MenuArrow } from '@components/ui/MenuArrow'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useReRenderOnEditorTransaction from '@hooks/useReRenderOnEditorTransaction'
import { useRovingToolbar } from '@hooks/useRovingToolbar'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { selectIsDesktopViewingMode, setDesktopPadMode } from '@services/desktopReadingMode'
import { padOverlays } from '@services/padOverlays'
import {
  type PadMode,
  selectInProgressBookmarkCount,
  selectIsSignedIn,
  useAuthStore,
  useChatStore,
  useStore,
  withInProgressBookmarks
} from '@stores'
import type { Editor } from '@tiptap/core'
import { commentOnEditorSelection } from '@utils/commentOnEditorSelection'
import {
  canCommentInDocument,
  selectCallerUserId,
  selectCanComment,
  selectDocumentEditingLocked,
  selectDocumentEffectiveRole
} from '@utils/documentAccessPolicy'
import { ariaKeyShortcuts, formatShortcut, matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import React, { useEffect, useState } from 'react'

import MediaInsertPanelSkeleton from '../../mediaPopovers/MediaInsertPanelSkeleton'
import { indicatorDotClassName } from '../indicatorDot'
import ToolbarButton from '../ToolbarButton'
import ToolbarDivider from '../ToolbarDivider'
import { isRowDisabled, type ToolbarMenuRow } from '../ToolbarMenuRows'
import ToolbarSelect from '../ToolbarSelect'
import { useUndoRedoState } from '../useUndoRedoState'
import { FilterSkeleton } from './FilterSkeleton'
import { MoreFormattingMenu } from './MoreFormattingMenu'
import StyleSelect from './StyleSelect'
import {
  clearRow,
  codeRows,
  historyRows,
  indentRows,
  insertRows,
  listRows,
  markRows,
  quoteRow,
  runEditCommand,
  tableGroups
} from './toolbarRows'
import { type ToolbarStage, useToolbarStage } from './toolbarStages'

const MediaInsertPanel = dynamic(() => import('../../mediaPopovers/MediaInsertPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<MediaInsertPanelSkeleton />} />
})

const BookmarkPanel = dynamic(
  () => import('@components/bookmarkPanel').then((m) => m.BookmarkPanel),
  { loading: (p) => <ChunkLoadFallback {...p} skeleton={<BookmarkPanelSkeleton />} /> }
)

const FilterPanel = dynamic(() => import('./FilterPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<FilterSkeleton />} />
})

const ICON_SIZE = 16

/** One command for a role that cannot edit, so the reader knows why the tools are gone. */
const ACCESS_CHIPS = {
  view: { label: 'View only', icon: Icons.bookOpen },
  comment: { label: 'Comment only', icon: Icons.comment }
} as const

const CommentToolbarButton = ({ editor, canComment }: { editor: Editor; canComment: boolean }) => (
  <ToolbarButton
    data-testid="toolbar-comment"
    disabled={!canComment}
    onClick={() => commentOnEditorSelection(editor, { scroll: true })}
    tooltip="Comment"
    shortcut={SHORTCUTS.comment}>
    <Icons.comment size={ICON_SIZE} />
  </ToolbarButton>
)

/** A command drawn in the bar; More draws the same row once the command folds. */
const RowButton = ({ row, locked }: { row: ToolbarMenuRow; locked: boolean }) => {
  const toggles = row.role !== 'menuitem'
  return (
    <ToolbarButton
      data-testid={row.testId}
      isActive={toggles ? row.checked : undefined}
      aria-pressed={toggles ? row.checked : undefined}
      disabled={locked || isRowDisabled(row)}
      // A one-shot command must not take the caret from the pad.
      onMouseDown={toggles ? undefined : (event) => event.preventDefault()}
      onClick={row.action}
      tooltip={row.label}
      shortcut={row.shortcut}>
      <row.icon size={ICON_SIZE} />
    </ToolbarButton>
  )
}

const PAD_MODE_OPTIONS = [
  {
    mode: 'editing' as const,
    label: 'Editing',
    shortcut: SHORTCUTS.editingMode,
    icon: Icons.pencil,
    testId: 'pad-mode-editing'
  },
  {
    mode: 'viewing' as const,
    label: 'Viewing',
    shortcut: SHORTCUTS.viewingMode,
    icon: Icons.bookOpen,
    testId: 'pad-mode-viewing'
  }
] as const

const PadModeMenuItems = ({ padMode }: { padMode: PadMode }) => {
  const { setIsOpen } = useContextMenuContext()
  const platform = useShortcutPlatform()

  return PAD_MODE_OPTIONS.map((option) => {
    const active = padMode === option.mode
    const Icon = option.icon
    return (
      <MenuItem
        key={option.mode}
        role="menuitemradio"
        aria-checked={active}
        aria-keyshortcuts={ariaKeyShortcuts(option.shortcut, platform)}
        data-testid={option.testId}
        onClick={() => {
          setDesktopPadMode(option.mode)
          setIsOpen(false)
        }}>
        <ContextMenuRow
          icon={<Icon size={ICON_SIZE} className="stroke-currentColor fill-none" />}
          trailing={
            <span className="flex items-center gap-2">
              <kbd aria-hidden="true" className="text-base-content/70 font-mono text-xs">
                {formatShortcut(option.shortcut, platform)}
              </kbd>
              {active && <Icons.check size={ICON_SIZE} className="text-primary" aria-hidden />}
            </span>
          }>
          {option.label}
        </ContextMenuRow>
      </MenuItem>
    )
  })
}

const PadModeMenu = ({ padMode, compact }: { padMode: PadMode; compact: boolean }) => {
  const isViewing = padMode === 'viewing'
  const ModeIcon = isViewing ? Icons.bookOpen : Icons.pencil

  return (
    <DropdownMenu
      placement="bottom-end"
      className="line-icons"
      trigger={({ ref, getProps }) => (
        <ToolbarButton
          ref={ref}
          {...getProps()}
          data-testid="toolbar-pad-mode"
          isActive={isViewing}
          shape={null}
          aria-label={isViewing ? 'Viewing mode' : 'Editing mode'}
          tooltip={isViewing ? 'Viewing mode' : 'Editing mode'}
          className={twMerge(
            'text-meta gap-1 px-2 font-medium',
            isViewing && 'text-[var(--primary-ink)]'
          )}>
          {(isViewing || compact) && <ModeIcon size={ICON_SIZE} aria-hidden />}
          {!compact && <span>{isViewing ? 'Viewing' : 'Editing'}</span>}
          <MenuArrow />
        </ToolbarButton>
      )}>
      <PadModeMenuItems padMode={padMode} />
    </DropdownMenu>
  )
}

/** Isolated transaction-hot formatting leaf so typing never re-renders cold utility controls. */
const FormattingControls = React.memo(function FormattingControls({
  editor,
  editingLocked,
  canComment,
  isHidden,
  stage
}: {
  editor: Editor
  editingLocked: boolean
  canComment: boolean
  isHidden: boolean
  stage: ToolbarStage
}) {
  useReRenderOnEditorTransaction(isHidden ? null : editor)
  const { canUndo, canRedo } = useUndoRedoState(editor)
  const [moreElement, setMoreElement] = useState<HTMLElement | null>(null)
  const [insertElement, setInsertElement] = useState<HTMLElement | null>(null)

  const history = historyRows(editor, { editingLocked, canUndo, canRedo })
  const lists = listRows(editor)
  const indents = indentRows(editor)
  const quote = quoteRow(editor)
  const code = codeRows(editor)
  const clear = clearRow(editor)
  const inserts = insertRows(editor)
  const inTable = editor.isActive('table')
  const tables = tableGroups(editor)

  // One command, one place: in the bar below its fold stage, in More from that stage on.
  const blocksFolded = stage >= 1
  const listsFolded = stage >= 2
  const insertFolded = stage >= 3
  const historyFolded = stage >= 4
  const tableFolded = stage >= 4
  const marks = markRows(editor, stage)

  const moreGroups: ToolbarMenuRow[][] = [
    historyFolded ? history : [],
    marks.folded,
    listsFolded ? [...lists, ...indents] : [],
    insertFolded ? inserts : [],
    ...(tableFolded && inTable ? tables : []),
    blocksFolded ? [quote, ...code, clear] : []
  ].filter((rows) => rows.length > 0)

  const mediaAnchor = insertFolded ? moreElement : insertElement

  return (
    <>
      {!historyFolded && (
        <>
          {history.map((row) => (
            <RowButton key={row.label} row={row} locked={editingLocked} />
          ))}
          <ToolbarDivider />
        </>
      )}

      <StyleSelect editor={editor} disabled={editingLocked} compact={stage >= 3} />

      <ToolbarDivider />

      {marks.inBar.map((row) => (
        <RowButton key={row.label} row={row} locked={editingLocked} />
      ))}

      {marks.inBar.length > 0 && <ToolbarDivider />}

      {/* No focus(): click blurs the pad, so focus() would steal caret back from URL field. */}
      <ToolbarButton
        editor={editor}
        type="hyperlink"
        data-testid="toolbar-hyperlink"
        disabled={editingLocked}
        onClick={() =>
          runEditCommand(() => editor.chain().scrollIntoView().openCreateHyperlinkPopover().run())
        }
        tooltip="Link"
        shortcut={SHORTCUTS.link}>
        <Icons.link size={ICON_SIZE} />
      </ToolbarButton>

      <CommentToolbarButton editor={editor} canComment={canComment} />

      {!insertFolded && (
        <ToolbarSelect
          groups={[inserts]}
          tooltip="Insert"
          text="Insert"
          icon={Icons.plus}
          testId="toolbar-insert"
          disabled={editingLocked}
          onElement={setInsertElement}
        />
      )}

      {/* The media panel hangs off a button that never shows, so folding keeps it mounted
          and slash Media still opens it. */}
      <Popover placement="bottom-start">
        <PopoverTrigger asChild>
          <button type="button" hidden tabIndex={-1} />
        </PopoverTrigger>
        <FoldedPopoverAnchor element={mediaAnchor} />
        <PopoverContent className={popoverPanelClassName}>
          <MediaInsertPanel />
          <FoldedFocusReturn element={mediaAnchor} />
        </PopoverContent>
        {!editingLocked && <PadPopoverSurfaceHost surface="insertMedia" />}
      </Popover>

      {inTable && !tableFolded && (
        <ToolbarSelect
          groups={tables}
          tooltip="Table"
          icon={Icons.table}
          testId="toolbar-table"
          disabled={editingLocked}
          className="min-w-52"
        />
      )}

      <ToolbarDivider />

      {!listsFolded && (
        <ToolbarSelect
          groups={[lists, indents]}
          tooltip="Lists"
          icon={Icons.bulletList}
          testId="toolbar-lists"
          disabled={editingLocked}
          className="min-w-52"
        />
      )}

      {!blocksFolded && (
        <>
          <RowButton row={quote} locked={editingLocked} />

          <ToolbarSelect
            groups={[code]}
            tooltip="Code"
            icon={Icons.code}
            testId="toolbar-code"
            disabled={editingLocked}
          />

          <ToolbarDivider />

          <RowButton row={clear} locked={editingLocked} />
        </>
      )}

      {moreGroups.length > 0 && (
        <MoreFormattingMenu
          groups={moreGroups}
          disabled={editingLocked}
          isActive={moreGroups.flat().some((row) => row.checked)}
          onElement={setMoreElement}
        />
      )}
    </>
  )
})

/** The loaded row. Its own component, so both hooks mount after the skeleton leaves. */
const ToolbarRow = ({
  label,
  children
}: {
  label: string
  children: (stage: ToolbarStage) => React.ReactNode
}) => {
  const { toolbarRef, onKeyDown, onFocusCapture } = useRovingToolbar()
  const stage = useToolbarStage(toolbarRef)

  return (
    // Pad shell borders: PadTitle `border-b`; this row `border-b` only (never `border-t`).
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={label}
      onKeyDown={onKeyDown}
      onFocusCapture={onFocusCapture}
      className={twMerge(
        'tiptap__toolbar border-base-300 bg-base-100 flex min-w-0 flex-row items-center justify-between gap-0.5 border-b px-3 py-1.5 sm:justify-start',
        'line-icons'
      )}>
      {children(stage)}
    </div>
  )
}

interface EditorToolbarProps {
  /** The pad fills it; the `/editor` playground has no pad well, so it gets no QR toggle. */
  qr?: { shown: boolean; disabled: boolean; onToggle: () => void }
  /** True while desktop Full Chat Mode hides `.toolbars` — pauses transaction re-renders and `⌥⌘M`. */
  isHidden?: boolean
}

const EditorToolbar = ({ qr, isHidden = false }: EditorToolbarProps) => {
  const editor = useStore((state) => state.settings.editor.instance)
  const loading = useStore((state) => state.settings.editor.loading)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const hasActiveFilters = useStore(
    (state) => state.settings.editor.filterResult.sortedSlugs.length > 0
  )
  // The bones and the loaded bar share one rule, so the swap moves no control.
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const callerUserId = useAuthStore(selectCallerUserId)
  const isMobile = useStore((state) => Boolean(state.settings.editor.isMobile))
  const padMode = useStore((state) => state.settings.padMode)
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const isViewing = useStore((state) => selectIsDesktopViewingMode(state.settings, callerUserId))
  const role = useStore((state) => selectDocumentEffectiveRole(state.settings, callerUserId))
  // A sync fault or removed access keeps the disabled tools; the chip is only for a role.
  const hasFault = useStore(
    (state) => state.settings.providerStatus === 'error' || Boolean(state.settings.accessRemoved)
  )
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)
  const settings = useSettingsOpener()
  const showModeSwitch = !editingLocked && !isMobile

  useEffect(() => {
    if (!editor || isHidden) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (matchesShortcut(event, SHORTCUTS.comment)) {
        if (!padOverlays.canRun('chat-toggle') || !canCommentInDocument()) return
        event.preventDefault()
        commentOnEditorSelection(editor, { scroll: true })
        return
      }

      if (!showModeSwitch) return
      const toViewing = matchesShortcut(event, SHORTCUTS.viewingMode)
      const toEditing = !toViewing && matchesShortcut(event, SHORTCUTS.editingMode)
      if (!toViewing && !toEditing) return
      if (!padOverlays.canRun('pad-mode')) return

      event.preventDefault()
      setDesktopPadMode(toViewing ? 'viewing' : 'editing')
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor, isHidden, showModeSwitch])

  if (loading || providerSyncing || !editor)
    return (
      <ToolbarSkeleton
        isSignedIn={isSignedIn}
        hasQr={Boolean(qr)}
        showModeSwitch={showModeSwitch}
      />
    )

  const showAuthTools = isAuthServiceAvailable && isSignedIn
  const chip = !hasFault && (role === 'view' || role === 'comment') ? ACCESS_CHIPS[role] : null

  return (
    <>
      <ToolbarRow label={chip?.label ?? (isViewing ? 'Viewing' : 'Formatting')}>
        {(stage) => (
          <>
            {chip ? (
              <div className="flex min-w-0 items-center">
                <span
                  data-testid="toolbar-access-chip"
                  className="border-base-300 rounded-field text-base-content/70 inline-flex h-7 shrink-0 items-center gap-1.5 border px-2 text-xs font-medium whitespace-nowrap">
                  <chip.icon size={14} aria-hidden />
                  {chip.label}
                </span>
                {role === 'comment' && (
                  <>
                    <ToolbarDivider />
                    <CommentToolbarButton editor={editor} canComment={canComment} />
                  </>
                )}
              </div>
            ) : isViewing ? (
              <div className="flex min-w-0 items-center gap-2">
                <span
                  data-testid="toolbar-viewing-indicator"
                  className="text-meta text-base-content/60 truncate">
                  Viewing — typing is off
                </span>
                <ToolbarDivider />
                <CommentToolbarButton editor={editor} canComment={canComment} />
              </div>
            ) : (
              <FormattingControls
                editor={editor}
                editingLocked={editingLocked}
                canComment={canComment}
                isHidden={isHidden}
                stage={stage}
              />
            )}

            {/* Right-side actions */}

            <div className="!ml-auto flex items-center gap-0.5">
              {showModeSwitch && (
                <>
                  <PadModeMenu padMode={padMode} compact={stage >= 2} />
                  <ToolbarDivider />
                </>
              )}
              {qr && (
                <ToolbarButton
                  data-testid="toolbar-qr"
                  tooltip="Document QR code"
                  isActive={qr.shown}
                  aria-pressed={qr.shown}
                  disabled={qr.disabled}
                  onClick={qr.onToggle}>
                  <Icons.qrCode size={ICON_SIZE} />
                </ToolbarButton>
              )}

              <ToolbarButton
                onClick={() =>
                  window.open('https://discord.gg/25JPG38J59', '_blank', 'noopener,noreferrer')
                }
                tooltip="Join Discord community">
                <Icons.discord size={ICON_SIZE} className="text-[#5865F2]" />
              </ToolbarButton>

              <ToolbarDivider />

              {showAuthTools && (
                <ToolbarButton onClick={() => settings.open('documents')} tooltip="Documents">
                  <Icons.documents size={ICON_SIZE} />
                </ToolbarButton>
              )}

              {showAuthTools && (
                <Popover placement="bottom-end">
                  <PopoverTrigger asChild>
                    <ToolbarButton
                      tooltip="Bookmarks"
                      aria-label={withInProgressBookmarks('Bookmarks', inProgressBookmarks)}
                      className="relative">
                      <Icons.bookmark size={ICON_SIZE} />
                      {inProgressBookmarks > 0 && (
                        <span
                          data-testid="bookmarks-in-progress-indicator"
                          className={indicatorDotClassName('ring-base-100')}
                          aria-hidden
                        />
                      )}
                    </ToolbarButton>
                  </PopoverTrigger>
                  <PopoverContent className={popoverPanelClassName}>
                    <BookmarkPanel />
                  </PopoverContent>
                  <PadPopoverSurfaceHost surface="bookmarks" />
                </Popover>
              )}

              <Popover placement="bottom-end">
                <PopoverTrigger asChild>
                  <ToolbarButton
                    tooltip={hasActiveFilters ? 'Filter (active)' : 'Filter'}
                    aria-label="Filter"
                    className="relative">
                    <Icons.filter size={ICON_SIZE} />
                    {hasActiveFilters && (
                      <span
                        data-testid="filter-active-indicator"
                        className={indicatorDotClassName('ring-base-100')}
                        aria-hidden
                      />
                    )}
                  </ToolbarButton>
                </PopoverTrigger>
                <PopoverContent className={popoverPanelClassName}>
                  <FilterPanel />
                </PopoverContent>
                <PadPopoverSurfaceHost surface="filter" />
              </Popover>
            </div>
          </>
        )}
      </ToolbarRow>

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default React.memo(EditorToolbar)
