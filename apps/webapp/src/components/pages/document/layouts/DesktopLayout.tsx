import { EmojiPanel } from '@components/chatroom/components/EmojiPanel'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { addMessageReaction } from '@components/chatroom/utils/messageReactionWrite'
import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import PadTitle from '@components/TipTap/pad-title-section/PadTitle'
import { DesktopPresentQrHost } from '@components/TipTap/pad-title-section/PresentQrCode'
import { PopoverInsideElementsProvider } from '@components/ui/Popover'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useFullReadMode } from '@services/desktopReadingMode'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import {
  DOCKED_WINDOW_ID,
  selectDocumentId,
  useChatStore,
  useChatWindowsStore,
  useHistoryStore,
  useStore
} from '@stores'
import { twMerge } from '@utils/twMerge'
import dynamic from 'next/dynamic'
import React, { type CSSProperties, useCallback, useEffect } from 'react'

import DesktopEditor from '../components/DesktopEditor'
import FullReadBar from '../components/FullReadBar'
import { HistoryChunkFallback } from '../components/HistoryChunkFallback'
import SkipToPadMain from '../components/SkipToPadMain'

const DesktopHistory = dynamic(() => import('@components/pages/history/desktop/DesktopHistory'), {
  ssr: false,
  loading: (props) => <HistoryChunkFallback {...props} variant="desktop" />
})

// Toolbar / pad-title popovers must not let FloatingFocusManager stamp `inert`
// inside the pad editor or any floating chat composer — keep all ProseMirror roots inside.
// Module-scoped so DesktopLayout does not capture `editor` in the render closure (#785).
const insideEditor = () => {
  if (typeof document === 'undefined') return []
  return Array.from(document.querySelectorAll<HTMLElement>('.ProseMirror'))
}

const DesktopLayout = () => {
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const documentId = useStore(selectDocumentId)

  const deviceClass = isMobile ? 'm_mobile' : 'm_desktop'
  const { isHistory } = useHistoryHash()
  const fullReadCtrl = useFullReadMode({ isHistory })

  // Clear chat windows cleanly on pad switch.
  useEffect(() => {
    if (!documentId) return
    const currentWinDoc = useChatWindowsStore.getState().documentId
    if (currentWinDoc && currentWinDoc !== documentId) {
      useChatWindowsStore.getState().resetAll(documentId)
    }
  }, [documentId])

  // Any `#history` entry except SectionChangeLine's heading-chat round-trip steps Full Chat
  // down to `preferredDock`, and stashes floating windows per `documentId` so returning restores them.
  useEffect(() => {
    if (!documentId) return
    if (isHistory) {
      composerEditorRegistry.flushAllDrafts()
      useChatWindowsStore.getState().stashForHistory(documentId)
      padOverlays.dismissTransient()
      const historyState = useHistoryStore.getState()
      const pending = historyState.pendingCompare
      if (
        historyState.returnToHeadingChat?.documentId === documentId ||
        (pending?.kind === 'section' &&
          pending.documentId === documentId &&
          pending.returnToHeadingChat)
      ) {
        return
      }
      headingChat.setLayout('reveal-document', { silent: true })
      return
    }
    useChatWindowsStore
      .getState()
      .restoreFromHistory(documentId, useDesktopPadGeometry.getState().editorWidth)
  }, [documentId, isHistory])

  // Desktop picker has two roles (react to message vs. insert into editor)
  // discriminated by `emojiPicker.eventType`; read fresh at click-time so
  // the handler identity stays stable.
  const handleSelect = useCallback((native: string) => {
    const chat = useChatStore.getState()
    const message = chat.emojiPicker.selectedMessage
    if (chat.emojiPicker.eventType === 'reactToMessage') {
      addMessageReaction(message, native)
    } else {
      const targetWindowId =
        chat.emojiPicker.targetWindowId ??
        useChatWindowsStore.getState().activeWindowId ??
        DOCKED_WINDOW_ID
      const targetEditor = composerEditorRegistry.get(targetWindowId)
      targetEditor?.commands.insertContent(native)
    }
    chat.closeEmojiPicker()
  }, [])

  if (isHistory) return <DesktopHistory />

  const fullReadStyle: CSSProperties | undefined = fullReadCtrl.fullRead
    ? ({ '--full-read-scale': String(fullReadCtrl.scale) } as CSSProperties)
    : undefined

  return (
    <PopoverInsideElementsProvider value={insideEditor}>
      <div
        data-theme={fullReadCtrl.fullRead ? fullReadCtrl.resolvedDataTheme : undefined}
        style={fullReadStyle}
        className={twMerge(
          'pad tiptap relative flex h-full flex-col border-solid',
          deviceClass,
          fullReadCtrl.fullRead && 'pad--full-read'
        )}>
        <SkipToPadMain />
        <PadTitle />
        {fullReadCtrl.fullRead && (
          <FullReadBar
            sectionState={fullReadCtrl.sectionState}
            onPrev={fullReadCtrl.stepPrev}
            onNext={fullReadCtrl.stepNext}
            canDecreaseScale={fullReadCtrl.canDecreaseScale}
            canIncreaseScale={fullReadCtrl.canIncreaseScale}
            onDecreaseScale={fullReadCtrl.decreaseScale}
            onIncreaseScale={fullReadCtrl.increaseScale}
            themeChoice={fullReadCtrl.themeChoice}
            onCycleTheme={fullReadCtrl.cycleTheme}
            onExit={fullReadCtrl.exit}
          />
        )}
        <DesktopEditor />
        <DesktopPresentQrHost />
        <EmojiPanel variant="desktop" onSelect={handleSelect}>
          <EmojiPanel.Selector />
        </EmojiPanel>
      </div>
    </PopoverInsideElementsProvider>
  )
}

export default DesktopLayout
