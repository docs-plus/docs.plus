import { Chatroom } from '@components/chatroom'
import FindBar from '@components/TipTap/find/FindBar'
import { HovercardPortal } from '@components/TipTap/hyperlinkPopovers/HovercardPortal'
import { HyperlinkPopoverPortal } from '@components/TipTap/hyperlinkPopovers/HyperlinkPopoverPortal'
import EditorToolbar from '@components/TipTap/toolbar/desktop/EditorToolbar'
import { useHeadingScrollSpy } from '@components/toc/hooks/useHeadingScrollSpy'
import { TocTickRail } from '@components/toc/TocTickRail'
import ResizeHandle from '@components/ui/ResizeHandle'
import { useDesktopPadGeometry, useDesktopPadShell } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { useStore } from '@stores'
import { isSessionExpired, shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { TOC_RAIL_WIDTH } from '@utils/resolveDesktopPadGeometry'
import { twMerge } from '@utils/twMerge'
import { memo, type RefObject, useEffect, useMemo, useRef, useState } from 'react'

import { useDesktopChatShortcuts } from '../hooks/useDesktopChatShortcuts'
import EditorContent from './EditorContent'
import { PadQrCode } from './PadQrCode'
import SessionExpiredBanner from './SessionExpiredBanner'
import { PAD_MAIN_ID } from './SkipToPadMain'
import TOC from './Toc'

const DesktopPadEditor = memo(function DesktopPadEditor({
  wrapperRef
}: {
  wrapperRef: RefObject<HTMLDivElement | null>
}) {
  return (
    <main
      ref={wrapperRef}
      id={PAD_MAIN_ID}
      tabIndex={-1}
      className="editorWrapper scrollbar-custom flex h-full min-w-0 grow scrollbar-thin flex-col items-center overflow-y-auto scroll-smooth border-t-0 bg-[var(--pad-well)] px-3 py-4 outline-none sm:px-6 sm:py-6">
      <EditorContent className="mb-12 border-t-0 px-6 pt-8 sm:mb-0 sm:p-8" />
    </main>
  )
})

const DesktopPadToc = memo(TOC)

const FullChatSessionExpiredBanner = memo(function FullChatSessionExpiredBanner() {
  const isFullChat = useDesktopPadGeometry((g) => g.effectiveLayout === 'full')
  const showBanner = useStore(
    (state) =>
      !state.settings.editor.providerSyncing && isSessionExpired(state.settings.providerStatus)
  )

  if (!isFullChat || !showBanner) {
    return null
  }

  return (
    <SessionExpiredBanner className="static mx-auto my-2 w-[calc(100%-1.5rem)] max-w-[52rem] shrink-0" />
  )
})

const DesktopPadChat = memo(function DesktopPadChat() {
  return (
    <Chatroom variant="desktop" className="contents">
      <Chatroom.Toolbar>
        <Chatroom.Toolbar.Breadcrumb />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Chatroom.Toolbar.SectionEditorsBadge />
          <Chatroom.Toolbar.ParticipantsList />
          <Chatroom.Toolbar.LayoutSwitcher />
          <div className="bg-base-200 rounded-field flex items-center">
            <Chatroom.Toolbar.PeekSectionButton />
            <Chatroom.Toolbar.BookmarksButton />
            <Chatroom.Toolbar.ShareButton />
            <Chatroom.Toolbar.NotificationToggle />
            <Chatroom.Toolbar.CloseButton />
          </div>
        </div>
      </Chatroom.Toolbar>

      <FullChatSessionExpiredBanner />
      <Chatroom.MessageFeed showScrollToBottom />
      <Chatroom.ChannelComposer className="w-full" />
    </Chatroom>
  )
})

// Mod-f stays with the browser until the first sync.
const DesktopPadFind = memo(function DesktopPadFind() {
  const editor = useStore((state) => state.settings.editor.instance)
  const ready = useStore(
    (state) => !state.settings.editor.loading && !state.settings.editor.providerSyncing
  )
  return editor && ready ? <FindBar editor={editor} variant="desktop" /> : null
})

const DesktopEditor = () => {
  const editorRowRef = useRef<HTMLDivElement>(null)
  const tocRef = useRef<HTMLDivElement>(null)
  const editorWrapperRef = useRef<HTMLDivElement>(null)
  const padPaneRef = useRef<HTMLDivElement>(null)
  const toolbarsRef = useRef<HTMLDivElement>(null)
  const documentId = useStore((state) => state.settings.metadata?.documentId)
  const isPrivate = useStore((state) => Boolean(state.settings.metadata?.isPrivate))
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))
  const showLoadingSyncError = useStore(
    (state) =>
      !state.settings.accessRemoved &&
      state.settings.editor.providerSyncing &&
      shouldShowSyncErrorWhileLoading(state.settings.providerStatus)
  )

  // Session-only, like the tick rail. A pad switch keeps this layout mounted, so the
  // shown state names its pad and a switch reads it as hidden. A Private pad shows no QR.
  const [qrDocumentId, setQrDocumentId] = useState<string | null>(null)
  const isQrShown = !isPrivate && documentId != null && qrDocumentId === documentId
  // On a Private pad the toggle greys out, like any tool that does not apply.
  const qr = useMemo(
    () => ({
      shown: isQrShown,
      disabled: isPrivate,
      onToggle: () => setQrDocumentId(isQrShown ? null : (documentId ?? null))
    }),
    [documentId, isPrivate, isQrShown]
  )

  const {
    isFullChat,
    effectiveTocIsRail: effectiveIsRail,
    effectiveTocWidth,
    isTocResizing,
    isTocSettlingToRail,
    isTocContentHidden,
    tocSashProps,
    openWideToc
  } = useDesktopPadShell({ editorRowRef, tocRef, padPaneRef, toolbarsRef })

  // Step down from Full Chat if the pad hits a loading sync error or access removal.
  useEffect(() => {
    if (isFullChat && (showLoadingSyncError || accessRemoved)) {
      headingChat.setLayout('reveal-document', { silent: true })
    }
  }, [isFullChat, showLoadingSyncError, accessRemoved])

  const tocHeightClass =
    effectiveIsRail || isTocSettlingToRail
      ? 'h-[calc(100%-var(--chat-panel-height,0px))]'
      : 'h-full'

  useHeadingScrollSpy(editorWrapperRef, { paused: isFullChat })
  useDesktopChatShortcuts()

  const tocWidthVar = `var(--toc-width, ${effectiveTocWidth}px)`

  const tocColumn = (
    <div
      ref={tocRef}
      className={twMerge(
        'tableOfContents relative z-[42] max-h-full min-h-0 min-w-0 shrink-0 bg-[var(--pad-well)]',
        tocHeightClass,
        !isTocResizing &&
          'motion-safe:transition-[height] motion-safe:duration-[var(--motion-overlay-in)] motion-safe:ease-out'
      )}
      style={{
        width: tocWidthVar,
        overflow: isTocContentHidden ? 'hidden' : undefined
      }}>
      <div
        className={twMerge(
          'h-full min-h-0',
          !isTocResizing &&
            'motion-safe:transition-opacity motion-safe:duration-[var(--motion-overlay-in)] motion-safe:ease-out',
          isTocContentHidden ? 'pointer-events-none w-0 overflow-hidden opacity-0' : 'opacity-100'
        )}>
        <DesktopPadToc />
      </div>
    </div>
  )

  return (
    <>
      {/* No entry animation: at S1 this still shows ToolbarSkeleton — identical pixels
          to the page skeleton's strip; fading it would blank and re-show the same bones.
          Swap the entire class string in Full Chat Mode so `sm:block` never defeats `hidden`. */}
      <div
        ref={toolbarsRef}
        className={
          isFullChat
            ? 'hidden'
            : 'toolbars bg-base-100 border-base-300 fixed bottom-0 z-[9] h-auto w-full border-t sm:relative sm:block sm:border-t-0'
        }>
        <EditorToolbar qr={qr} isHidden={isFullChat} />
      </div>

      <div
        ref={editorRowRef}
        className="editor relative flex size-full min-h-0 flex-row-reverse bg-[var(--pad-well)]">
        <div className="workspaceStage relative flex min-h-0 min-w-0 flex-1 flex-row">
          <div
            ref={padPaneRef}
            className={twMerge(
              'padPane group/padcol relative isolate z-0 flex min-h-0 min-w-0 flex-1 flex-col',
              isFullChat && 'not-print:invisible'
            )}>
            <DesktopPadFind />
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-row-reverse">
              <DesktopPadEditor wrapperRef={editorWrapperRef} />
              {effectiveIsRail && (
                <div
                  className="tableOfContents relative z-[42] h-[calc(100%-var(--chat-panel-height,0px))] max-h-full min-h-0 min-w-0 shrink-0 bg-[var(--pad-well)]"
                  style={{ width: TOC_RAIL_WIDTH }}>
                  <TocTickRail onOpenWide={openWideToc} />
                </div>
              )}
              {isQrShown && <PadQrCode />}
            </div>
          </div>

          <DesktopPadChat />
        </div>

        {!effectiveIsRail && (
          <>
            {tocColumn}
            <div
              className="absolute top-0 bottom-[var(--chat-panel-height,0px)] z-[41] w-0"
              style={{ left: tocWidthVar }}>
              <ResizeHandle
                data-resize-sash="toc"
                aria-label="Resize table of contents"
                {...tocSashProps}
              />
            </div>
          </>
        )}
      </div>

      <HyperlinkPopoverPortal />
      <HovercardPortal />
    </>
  )
}

export default DesktopEditor
