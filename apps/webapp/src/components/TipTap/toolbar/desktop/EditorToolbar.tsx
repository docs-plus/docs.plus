import { BookmarkPanelSkeleton } from '@components/bookmarkPanel/components/BookmarkPanelSkeleton'
import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import { useSettingsOpener } from '@components/settings/hooks/useSettingsOpener'
import { SettingsTakeover } from '@components/settings/SettingsTakeover'
import ToolbarSkeleton from '@components/skeleton/ToolbarSkeleton'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useReRenderOnEditorTransaction from '@hooks/useReRenderOnEditorTransaction'
import { Icons } from '@icons'
import useCopyDocumentToClipboard from '@pages/document/hooks/useCopyDocumentToClipboard'
import useTurnSelectedTextIntoComment from '@pages/document/hooks/useTurnSelectedTextIntoComment'
import { headingChat } from '@services/headingChat'
import {
  selectInProgressBookmarkCount,
  selectIsSignedIn,
  useAuthStore,
  useChatStore,
  useStore,
  withInProgressBookmarks
} from '@stores'
import {
  canCommentInDocument,
  isDocumentEditingLocked,
  selectCallerUserId,
  selectCanComment,
  selectDocumentEditingLocked
} from '@utils/documentAccessPolicy'
import dynamic from 'next/dynamic'
import React, { useEffect } from 'react'

import MediaInsertPanelSkeleton from '../../mediaPopovers/MediaInsertPanelSkeleton'
import { indicatorDotClassName } from '../indicatorDot'
import ToolbarButton from '../ToolbarButton'
import ToolbarDivider from '../ToolbarDivider'
import ToolbarSelect from '../ToolbarSelect'
import { DocumentSettingsSkeleton } from './DocumentSettingsSkeleton'
import { FilterSkeleton } from './FilterSkeleton'
import { filterOpenRequest, insertMediaOpenRequest } from './popoverOpenRequest'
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

interface EditorToolbarProps {
  /** The pad fills it; the `/editor` playground has no pad well, so it gets no QR toggle. */
  qr?: { shown: boolean; disabled: boolean; onToggle: () => void }
  /** True while desktop Full Chat Mode hides `.toolbars` — pauses transaction re-renders and `⌘⌥M`. */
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
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const canComment = useStore((state) => selectCanComment(state.settings, callerUserId))
  const inProgressBookmarks = useChatStore(selectInProgressBookmarkCount)
  const settings = useSettingsOpener()

  useReRenderOnEditorTransaction(isHidden ? null : (editor ?? null))

  const { createComment } = useTurnSelectedTextIntoComment()
  const { copyDocumentToClipboard, copied } = useCopyDocumentToClipboard(editor ?? null)
  const copyDocumentTooltip = copied ? 'Copied!' : 'Copy document'

  useEffect(() => {
    if (!editor || isHidden) return

    const onKeyDown = (event: KeyboardEvent) => {
      const isMod = event.metaKey || event.ctrlKey
      if (!isMod || !event.altKey) return
      if (event.key.toLowerCase() !== 'm') return
      if (!canCommentInDocument()) return

      event.preventDefault()
      createComment(editor)
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor, createComment, isHidden])

  if (loading || providerSyncing || !editor)
    return <ToolbarSkeleton isSignedIn={isSignedIn} hasQr={Boolean(qr)} />

  const runEditCommand = (command: () => void) => {
    if (isDocumentEditingLocked()) return
    command()
  }

  return (
    <>
      {/* Pad shell borders: PadTitle `border-b` (header↔toolbar); this row `border-b` only (toolbar↔workspace); sheet top edge is `.tiptap__editor` in _blocks.scss — do not add `border-t` here or you double the header seam. */}
      <div
        role="toolbar"
        aria-label="Formatting"
        className="tiptap__toolbar border-base-300 bg-base-100 flex min-w-0 flex-row items-center justify-between gap-0.5 border-b px-3 py-1.5 sm:justify-start">
        <StyleSelect editor={editor} disabled={editingLocked} />

        <ToolbarDivider />

        {/* Text formatting */}

        <ToolbarButton
          editor={editor}
          type="bold"
          data-testid="toolbar-bold"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleBold().run())}
          tooltip="Bold (⌘+B)">
          <Icons.bold size={ICON_SIZE} />
        </ToolbarButton>

        <ToolbarButton
          editor={editor}
          type="italic"
          data-testid="toolbar-italic"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleItalic().run())}
          tooltip="Italic (⌘+I)">
          <Icons.italic size={ICON_SIZE} />
        </ToolbarButton>

        <ToolbarButton
          editor={editor}
          type="underline"
          data-testid="toolbar-underline"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleUnderline().run())}
          tooltip="Underline (⌘+U)">
          <Icons.underline size={ICON_SIZE} />
        </ToolbarButton>

        <ToolbarButton
          editor={editor}
          type="strike"
          data-testid="toolbar-strike"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleStrike().run())}
          tooltip="Strikethrough (⌘+⇧+S)">
          <Icons.strikethrough size={ICON_SIZE} />
        </ToolbarButton>

        <ToolbarButton
          editor={editor}
          type="highlight"
          data-testid="toolbar-highlight"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleHighlight().run())}
          tooltip="Highlight (⌘+⇧+H)">
          <Icons.highlight size={ICON_SIZE} />
        </ToolbarButton>

        <ToolbarDivider />

        {/* Rich content */}

        <Popover placement="bottom-start">
          <PopoverTrigger asChild>
            <ToolbarButton disabled={editingLocked} tooltip="Insert media">
              <Icons.image size={ICON_SIZE} />
            </ToolbarButton>
          </PopoverTrigger>
          <PopoverContent className={popoverPanelClassName}>
            <MediaInsertPanel />
          </PopoverContent>
          {!editingLocked && <insertMediaOpenRequest.Listener />}
        </Popover>

        <ToolbarButton
          data-testid="toolbar-comment"
          disabled={!canComment}
          onClick={() => createComment(editor)}
          tooltip="Comment (⌘+⌥+M)">
          <Icons.comment size={ICON_SIZE} />
        </ToolbarButton>

        {/* No focus(): the click blurs the pad, so focus() would refocus it in a rAF and
            take the caret back from the URL field. scrollIntoView() keeps the scroll that focus() did. */}
        <ToolbarButton
          editor={editor}
          type="hyperlink"
          data-testid="toolbar-hyperlink"
          disabled={editingLocked}
          onClick={() =>
            runEditCommand(() => editor.chain().scrollIntoView().openCreateHyperlinkPopover().run())
          }
          tooltip="Hyperlink (⌘+K)">
          <Icons.link size={ICON_SIZE} />
        </ToolbarButton>

        {/* Lists dropdown */}

        <ToolbarDivider />

        <ToolbarSelect
          editor={editor}
          disabled={editingLocked}
          fallbackIcon={Icons.bulletList}
          tooltip="Lists"
          testId="toolbar-lists"
          items={[
            {
              value: 'bulletList',
              label: 'Bullet list',
              icon: Icons.bulletList,
              action: () => runEditCommand(() => editor.chain().focus().toggleBulletList().run()),
              testId: 'toolbar-bullet-list'
            },
            {
              value: 'orderedList',
              label: 'Ordered list',
              icon: Icons.orderedList,
              action: () => runEditCommand(() => editor.chain().focus().toggleOrderedList().run()),
              testId: 'toolbar-ordered-list'
            },
            {
              value: 'taskList',
              label: 'Task list',
              icon: Icons.taskList,
              action: () => runEditCommand(() => editor.chain().focus().toggleTaskList().run()),
              testId: 'toolbar-task-list'
            }
          ]}
        />

        {/* Blockquote */}

        <ToolbarButton
          editor={editor}
          type="blockquote"
          data-testid="toolbar-blockquote"
          disabled={editingLocked}
          onClick={() => runEditCommand(() => editor.chain().focus().toggleBlockquote().run())}
          tooltip="Blockquote">
          <Icons.blockquote size={ICON_SIZE} />
        </ToolbarButton>

        {/* Code dropdown */}

        <ToolbarSelect
          editor={editor}
          disabled={editingLocked}
          fallbackIcon={Icons.code}
          tooltip="Code"
          testId="toolbar-code"
          items={[
            {
              value: 'codeBlock',
              attrs: { language: /^(?!mermaid$)/ },
              label: 'Code block',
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
          ]}
        />

        <ToolbarDivider />

        <ToolbarButton
          data-testid="toolbar-clear-formatting"
          disabled={editingLocked || !editor.can().clearFormatting()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runEditCommand(() => editor.chain().focus().clearFormatting().run())}
          tooltip={'Clear formatting (⌘+\\)'}>
          <Icons.clearFormatting size={ICON_SIZE} />
        </ToolbarButton>

        {/* Right-side actions */}

        <div className="!ml-auto flex items-center gap-0.5">
          <ToolbarButton
            onClick={() => window.open('https://discord.gg/25JPG38J59', '_blank')}
            tooltip="Join Discord community">
            <Icons.discord size={ICON_SIZE} className="text-[#5865F2]" />
          </ToolbarButton>

          <ToolbarDivider />

          <ToolbarButton onClick={copyDocumentToClipboard} tooltip={copyDocumentTooltip}>
            <span className={`swap ${copied ? 'swap-active' : ''}`} aria-hidden>
              <Icons.check size={ICON_SIZE} className="swap-on text-success stroke-[1.75]" />
              <Icons.copy size={ICON_SIZE} className="swap-off stroke-[1.75]" />
            </span>
          </ToolbarButton>

          {isAuthServiceAvailable && isSignedIn && (
            <ToolbarButton onClick={() => settings.open('documents')} tooltip="Documents">
              <Icons.documents size={ICON_SIZE} />
            </ToolbarButton>
          )}

          {isSignedIn && <ToolbarDivider />}

          <ToolbarButton
            data-testid="toolbar-open-floating-chat"
            onClick={() => headingChat.openFloating()}
            tooltip="Open section chat">
            <Icons.chatroom size={ICON_SIZE} />
          </ToolbarButton>

          {isSignedIn && (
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
            </Popover>
          )}

          <Popover placement="bottom-end">
            <PopoverTrigger asChild>
              <ToolbarButton
                tooltip={hasActiveFilters ? 'Filter document (active)' : 'Filter document'}
                aria-label="Filter document"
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
            <filterOpenRequest.Listener />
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
              <ToolbarButton tooltip="Document settings" tooltipPlacement="left">
                <Icons.settings size={ICON_SIZE} />
              </ToolbarButton>
            </PopoverTrigger>
            <PopoverContent className={popoverPanelClassName}>
              <DocumentSettingsPanel />
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <SettingsTakeover {...settings.takeover} />
    </>
  )
}

export default React.memo(EditorToolbar)
