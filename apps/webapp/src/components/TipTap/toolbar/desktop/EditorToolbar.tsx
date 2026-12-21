import { BookmarkPanelSkeleton } from '@components/bookmarkPanel/components/BookmarkPanelSkeleton'
import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import ToolbarSkeleton from '@components/skeleton/ToolbarSkeleton'
import { PadPopoverSurfaceHost } from '@components/TipTap/PadPopoverSurfaceHost'
import { ContextMenuRow, MenuItem, useContextMenuContext } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useReRenderOnEditorTransaction from '@hooks/useReRenderOnEditorTransaction'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import {
  canDesktopEditorBeEditable,
  selectIsDesktopViewingMode,
  setDesktopPadMode
} from '@services/desktopReadingMode'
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
  selectDocumentEditingLocked
} from '@utils/documentAccessPolicy'
import { ariaKeyShortcuts, formatShortcut, matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import React, { useEffect, useMemo } from 'react'

import MediaInsertPanelSkeleton from '../../mediaPopovers/MediaInsertPanelSkeleton'
import { indicatorDotClassName } from '../indicatorDot'
import ToolbarButton from '../ToolbarButton'
import ToolbarDivider from '../ToolbarDivider'
import ToolbarSelect from '../ToolbarSelect'
import { DocumentSettingsSkeleton } from './DocumentSettingsSkeleton'
import { FilterSkeleton } from './FilterSkeleton'
import StyleSelect from './StyleSelect'

const MediaInsertPanel = dynamic(() => import('../../mediaPopovers/MediaInsertPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<MediaInsertPanelSkeleton />} />
})

const DocumentSettingsPanel = dynamic(() => import('./DocumentSettingsPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<DocumentSettingsSkeleton />} />
})

const BookmarkPanel = dynamic(
  () => import('@components/bookmarkPanel').then((m) => m.BookmarkPanel),
  { loading: (p) => <ChunkLoadFallback {...p} skeleton={<BookmarkPanelSkeleton />} /> }
)

const FilterPanel = dynamic(() => import('./FilterPanel'), {
  loading: (p) => <ChunkLoadFallback {...p} skeleton={<FilterSkeleton />} />
})

const ICON_SIZE = 16

const runEditCommand = (command: () => void) => {
  if (!canDesktopEditorBeEditable()) return
  command()
}

const MARK_BUTTONS = [
  {
    type: 'bold',
    testId: 'toolbar-bold',
    tooltip: 'Bold',
    shortcut: SHORTCUTS.bold,
    icon: Icons.bold,
    run: (editor: Editor) => editor.chain().focus().toggleBold().run()
  },
  {
    type: 'italic',
    testId: 'toolbar-italic',
    tooltip: 'Italic',
    shortcut: SHORTCUTS.italic,
    icon: Icons.italic,
    run: (editor: Editor) => editor.chain().focus().toggleItalic().run()
  },
  {
    type: 'underline',
    testId: 'toolbar-underline',
    tooltip: 'Underline',
    shortcut: SHORTCUTS.underline,
    icon: Icons.underline,
    run: (editor: Editor) => editor.chain().focus().toggleUnderline().run()
  },
  {
    type: 'strike',
    testId: 'toolbar-strike',
    tooltip: 'Strikethrough',
    shortcut: SHORTCUTS.strike,
    icon: Icons.strikethrough,
    run: (editor: Editor) => editor.chain().focus().toggleStrike().run()
  },
  {
    type: 'highlight',
    testId: 'toolbar-highlight',
    tooltip: 'Highlight',
    shortcut: SHORTCUTS.highlight,
    icon: Icons.highlight,
    run: (editor: Editor) => editor.chain().focus().toggleHighlight().run()
  }
] as const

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

const PadModeMenu = ({ padMode }: { padMode: PadMode }) => {
  const isViewing = padMode === 'viewing'

  return (
    <DropdownMenu
      placement="bottom-end"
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
            'text-meta gap-1.5 px-2 font-medium',
            isViewing && 'text-[var(--primary-ink)]'
          )}>
          {isViewing && <Icons.bookOpen size={ICON_SIZE} aria-hidden />}
          <span>{isViewing ? 'Viewing' : 'Editing'}</span>
          <Icons.chevronDown
            size={12}
            className="stroke-currentColor fill-none opacity-60"
            aria-hidden
          />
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
  isHidden
}: {
  editor: Editor
  editingLocked: boolean
  canComment: boolean
  isHidden: boolean
}) {
  useReRenderOnEditorTransaction(isHidden ? null : editor)

  const listItems = useMemo(
    () => [
      {
        value: 'bulletList',
        label: 'Bullet list',
        shortcut: SHORTCUTS.bulletList,
        icon: Icons.bulletList,
        action: () => runEditCommand(() => editor.chain().focus().toggleBulletList().run()),
        testId: 'toolbar-bullet-list'
      },
      {
        value: 'orderedList',
        label: 'Ordered list',
        shortcut: SHORTCUTS.orderedList,
        icon: Icons.orderedList,
        action: () => runEditCommand(() => editor.chain().focus().toggleOrderedList().run()),
        testId: 'toolbar-ordered-list'
      },
      {
        value: 'taskList',
        label: 'Task list',
        shortcut: SHORTCUTS.taskList,
        icon: Icons.taskList,
        action: () => runEditCommand(() => editor.chain().focus().toggleTaskList().run()),
        testId: 'toolbar-task-list'
      }
    ],
    [editor]
  )

  const codeItems = useMemo(
    () => [
      {
        value: 'codeBlock',
        attrs: { language: /^(?!mermaid$)/ },
        label: 'Code block',
        shortcut: SHORTCUTS.codeBlock,
        icon: Icons.codeBlock,
        // toggleCodeBlock on a diagram would make a paragraph.
        action: () =>
          runEditCommand(() =>
            editor.isActive('codeBlock', { language: 'mermaid' })
              ? editor.chain().focus().updateAttributes('codeBlock', { language: null }).run()
              : editor.chain().focus().toggleCodeBlock().run()
          ),
        testId: 'toolbar-code-block'
      },
      {
        value: 'inlineCode',
        label: 'Inline code',
        shortcut: SHORTCUTS.inlineCode,
        icon: Icons.code,
        action: () => runEditCommand(() => editor.chain().focus().toggleInlineCode().run()),
        testId: 'toolbar-inline-code'
      },
      {
        value: 'codeBlock',
        attrs: { language: 'mermaid' },
        label: 'Diagram',
        icon: Icons.diagram,
        // insertMermaid refuses inside a code block, so this row does nothing there (#521).
        action: () => runEditCommand(() => editor.chain().focus().insertMermaid().run()),
        testId: 'toolbar-diagram'
      }
    ],
    [editor]
  )

  return (
    <>
      <StyleSelect editor={editor} disabled={editingLocked} />

      <ToolbarDivider />

      {MARK_BUTTONS.map(({ type, testId, tooltip, shortcut, icon: Icon, run }) => (
        <ToolbarButton
          key={type}
          editor={editor}
          type={type}
          data-testid={testId}
          disabled={editingLocked}
          onClick={() => runEditCommand(() => run(editor))}
          tooltip={tooltip}
          shortcut={shortcut}>
          <Icon size={ICON_SIZE} />
        </ToolbarButton>
      ))}

      <ToolbarDivider />

      <Popover placement="bottom-start">
        <PopoverTrigger asChild>
          <ToolbarButton disabled={editingLocked} tooltip="Insert media">
            <Icons.image size={ICON_SIZE} />
          </ToolbarButton>
        </PopoverTrigger>
        <PopoverContent className={popoverPanelClassName}>
          <MediaInsertPanel />
        </PopoverContent>
        {!editingLocked && <PadPopoverSurfaceHost surface="insertMedia" />}
      </Popover>

      <CommentToolbarButton editor={editor} canComment={canComment} />

      {/* No focus(): click blurs the pad, so focus() would steal caret back from URL field. */}
      <ToolbarButton
        editor={editor}
        type="hyperlink"
        data-testid="toolbar-hyperlink"
        disabled={editingLocked}
        onClick={() =>
          runEditCommand(() => editor.chain().scrollIntoView().openCreateHyperlinkPopover().run())
        }
        tooltip="Hyperlink"
        shortcut={SHORTCUTS.link}>
        <Icons.link size={ICON_SIZE} />
      </ToolbarButton>

      <ToolbarDivider />

      <ToolbarSelect
        editor={editor}
        disabled={editingLocked}
        fallbackIcon={Icons.bulletList}
        tooltip="Lists"
        testId="toolbar-lists"
        items={listItems}
      />

      <ToolbarButton
        editor={editor}
        type="blockquote"
        data-testid="toolbar-blockquote"
        disabled={editingLocked}
        onClick={() => runEditCommand(() => editor.chain().focus().toggleBlockquote().run())}
        tooltip="Blockquote"
        shortcut={SHORTCUTS.blockquote}>
        <Icons.blockquote size={ICON_SIZE} />
      </ToolbarButton>

      <ToolbarSelect
        editor={editor}
        disabled={editingLocked}
        fallbackIcon={Icons.code}
        tooltip="Code"
        testId="toolbar-code"
        items={codeItems}
      />

      <ToolbarDivider />

      <ToolbarButton
        data-testid="toolbar-clear-formatting"
        disabled={editingLocked || !editor.can().clearFormatting()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => runEditCommand(() => editor.chain().focus().clearFormatting().run())}
        tooltip="Clear formatting"
        shortcut={SHORTCUTS.clearFormatting}>
        <Icons.clearFormatting size={ICON_SIZE} />
      </ToolbarButton>
    </>
  )
})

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

  return (
    <>
      {/* Pad shell borders: PadTitle `border-b`; this row `border-b` only (never `border-t`). */}
      <div
        role="toolbar"
        aria-label={isViewing ? 'Viewing' : 'Formatting'}
        className="tiptap__toolbar border-base-300 bg-base-100 flex min-w-0 flex-row items-center justify-between gap-0.5 border-b px-3 py-1.5 sm:justify-start">
        {isViewing ? (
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
          />
        )}

        {/* Right-side actions */}

        <div className="!ml-auto flex items-center gap-0.5">
          {showModeSwitch && (
            <>
              <PadModeMenu padMode={padMode} />
              <ToolbarDivider />
            </>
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

          {showAuthTools && <ToolbarDivider />}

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

          <ToolbarDivider />

          <Popover placement="bottom-end">
            <PopoverTrigger asChild>
              <ToolbarButton tooltip="Details" tooltipPlacement="left">
                <Icons.info size={ICON_SIZE} />
              </ToolbarButton>
            </PopoverTrigger>
            <PopoverContent className={popoverPanelClassName}>
              <DocumentSettingsPanel />
            </PopoverContent>
            <PadPopoverSurfaceHost surface="documentSettings" />
          </Popover>
        </div>
      </div>

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default React.memo(EditorToolbar)
