import { EmojiPanel } from '@components/chatroom/components/EmojiPanel'
import { composerEditorRegistry } from '@components/chatroom/services/composerEditorRegistry'
import { addMessageReaction } from '@components/chatroom/utils/messageReactionWrite'
import DesktopHistory from '@components/pages/history/desktop/DesktopHistory'
import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import PadTitle from '@components/TipTap/pad-title-section/PadTitle'
import { PopoverInsideElementsProvider } from '@components/ui/Popover'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import {
  selectDocumentId,
  useChatStore,
  useFloatingWindowsStore,
  useHistoryStore,
  useStore
} from '@stores'
import React, { useCallback, useEffect } from 'react'

import DesktopEditor from '../components/DesktopEditor'
import SkipToPadMain from '../components/SkipToPadMain'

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

  // Clear floating tray cleanly on pad switch.
  useEffect(() => {
    if (!documentId) return
    const currentFloatDoc = useFloatingWindowsStore.getState().documentId
    if (currentFloatDoc && currentFloatDoc !== documentId) {
      useFloatingWindowsStore.getState().resetAll(documentId)
    }
  }, [documentId])

  // Any `#history` entry except SectionChangeLine's heading-chat round-trip steps Full Chat
  // down to `preferredDock`, and stashes floating windows per `documentId` so returning restores them.
  useEffect(() => {
    if (!documentId) return
    if (isHistory) {
      composerEditorRegistry.flushAllDrafts()
      useFloatingWindowsStore.getState().stashForHistory(documentId)
      padOverlays.dismissTransient()
      const pending = useHistoryStore.getState().pendingCompare
      if (pending?.kind === 'section' && pending.returnToHeadingChat) return
      headingChat.setLayout('reveal-document', { silent: true })
      return
    }
    useFloatingWindowsStore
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
      const targetWindowId = chat.emojiPicker.targetWindowId
      const targetEditor =
        (targetWindowId ? composerEditorRegistry.get(targetWindowId) : null) ??
        chat.chatRoom.editorInstance
      targetEditor?.commands.insertContent(native)
    }
    chat.closeEmojiPicker()
  }, [])

  if (isHistory) return <DesktopHistory />

  return (
    <PopoverInsideElementsProvider value={insideEditor}>
      <div className={`pad tiptap relative flex h-full flex-col border-solid ${deviceClass}`}>
        <SkipToPadMain />
        <PadTitle />
        <DesktopEditor />
        <EmojiPanel variant="desktop" onSelect={handleSelect}>
          <EmojiPanel.Selector />
        </EmojiPanel>
      </div>
    </PopoverInsideElementsProvider>
  )
}

export default DesktopLayout
