import { emojiReaction } from '@api'
import { EmojiPanel } from '@components/chatroom/components/EmojiPanel'
import DesktopHistory from '@components/pages/history/desktop/DesktopHistory'
import { useHistoryHash } from '@components/pages/history/historyShareUrl'
import PadTitle from '@components/TipTap/pad-title-section/PadTitle'
import { PopoverInsideElementsProvider } from '@components/ui/Popover'
import { canCommentInDocument } from '@hooks/isDocumentEditingLocked'
import { headingChat } from '@services/headingChat'
import { padOverlays } from '@services/padOverlays'
import { useChatStore, useHistoryStore, useStore } from '@stores'
import React, { useCallback, useEffect } from 'react'

import DesktopEditor from '../components/DesktopEditor'
import SkipToPadMain from '../components/SkipToPadMain'

// Toolbar / pad-title popovers must not let FloatingFocusManager stamp `inert`
// inside the editor — that recreates media node views. Keep the editor root inside.
// Module-scoped so DesktopLayout does not capture `editor` in the render closure (#785).
const insideEditor = () => {
  const dom = useStore.getState().settings.editor.instance?.view.dom
  return dom ? [dom] : []
}

const DesktopLayout = () => {
  const isMobile = useStore((state) => state.settings.editor.isMobile)

  const deviceClass = isMobile ? 'm_mobile' : 'm_desktop'
  const { isHistory } = useHistoryHash()

  // Any `#history` entry except SectionChangeLine's heading-chat round-trip steps Full Chat
  // down to `preferredDock`, so exiting History reveals the document instead of a full-screen chat.
  useEffect(() => {
    if (!isHistory) return
    padOverlays.dismissTransient()
    const pending = useHistoryStore.getState().pendingCompare
    if (pending?.kind === 'section' && pending.returnToHeadingChat) return
    headingChat.setLayout('reveal-document', { silent: true })
  }, [isHistory])

  // Desktop picker has two roles (react to message vs. insert into editor)
  // discriminated by `emojiPicker.eventType`; read fresh at click-time so
  // the handler identity stays stable.
  const handleSelect = useCallback((native: string) => {
    const chat = useChatStore.getState()
    const message = chat.emojiPicker.selectedMessage
    if (chat.emojiPicker.eventType === 'reactToMessage') {
      if (message && canCommentInDocument()) emojiReaction(message, native)
    } else {
      chat.chatRoom.editorInstance?.commands.insertContent(native)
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
