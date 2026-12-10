import {
  readFormattingToolbarExpanded,
  writeFormattingToolbarExpanded
} from '@components/chatroom/components/MessageComposer/helpers/composerToolbarSession'
import { presenceRoom } from '@services/presenceRoom'
import {
  selectDocumentId,
  selectWindowById,
  useAuthStore,
  useChatStore,
  useChatWindowsStore,
  useStore
} from '@stores'
import { EditorContent } from '@tiptap/react'
import { twMerge } from '@utils/twMerge'
import { nudgeVirtualKeyboardOpenFromVisualViewport } from '@utils/virtualKeyboardMetrics'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useChatroomContext } from '../../ChatroomContext'
import { Actions, EmojiButton } from './components/Actions'
import { ComposerEmojiPanel } from './components/ComposerEmojiPanel'
import { Context } from './components/Context'
import { Input } from './components/Input'
import { ComposerDesktopLayout, ComposerLayout, ComposerMobileLayout } from './components/layouts'
import { Toolbar } from './components/Toolbar'
import { ComposerAttachmentActionsContext } from './context/ComposerAttachmentActionsContext'
import { MessageComposerContext } from './context/MessageComposerContext'
import { isComposerInsertEmojiPickerOpen } from './helpers/dismissComposerOverlays'
import { useComposerSession } from './hooks/useComposerSession'
import { useComposerEmojiPanelStore } from './stores/composerEmojiPanelStore'

const MessageComposer = ({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}) => {
  const {
    channelId,
    send: contextSend,
    variant,
    windowId,
    headingId,
    surface
  } = useChatroomContext()
  const isMobile = variant === 'mobile'
  const user = useAuthStore((state) => state.profile)
  const workspaceId = useStore(selectDocumentId)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const [showFormattingToolbar, setShowFormattingToolbar] = useState(false)
  const focusRequest = useChatWindowsStore(
    (state) => selectWindowById(state, windowId)?.composerFocusRequest
  )
  const isEmojiPickerOpen = useChatStore((state) =>
    isComposerInsertEmojiPickerOpen(state.emojiPicker)
  )
  const isEmojiPanelOpen = useComposerEmojiPanelStore((state) => state.isOpen)
  const choosingEmoji = isMobile ? isEmojiPanelOpen : isEmojiPickerOpen

  const {
    editor,
    replyMessageMemory,
    editMessageMemory,
    commentMessageMemory,
    setEditMsgMemory,
    setReplyMsgMemory,
    setCommentMsgMemory,
    submitMessage,
    canSend,
    isEmojiOnly,
    attachmentActions
  } = useComposerSession({
    windowId,
    channelId,
    workspaceId,
    user,
    contextSend,
    isMobile,
    surface,
    editorRef
  })

  useEffect(() => {
    if (!workspaceId || !channelId) return
    const expanded = readFormattingToolbarExpanded(workspaceId, channelId)
    setShowFormattingToolbar(expanded ?? false)
  }, [workspaceId, channelId])

  useEffect(() => {
    if (!isMobile || !editor) return
    const dom = editor.view.dom
    const onFocusIn = () => {
      const { isOpen, close } = useComposerEmojiPanelStore.getState()
      if (isOpen) close()
    }
    const onPopState = () => {
      const { isOpen, close } = useComposerEmojiPanelStore.getState()
      if (!isOpen) return
      // Landing back ON our own entry (not off it) means some other surface's back()
      // consumed an entry pushed on top of ours. One example is useHistoryDismiss
      // closing an unrelated sheet. That is not a user gesture aimed at this panel,
      // so ignore it.
      if ((window.history.state as { composerEmojiPanel?: true } | null)?.composerEmojiPanel) return
      close()
      editor.commands.focus()
    }
    dom.addEventListener('focusin', onFocusIn)
    window.addEventListener('popstate', onPopState)
    return () => {
      dom.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('popstate', onPopState)
    }
  }, [editor, isMobile])

  // Reaction pickers never send: the selectors above read the composer emoji UI only.
  useEffect(() => {
    if (!choosingEmoji) return
    return presenceRoom.activity('choosingEmoji')
  }, [choosingEmoji])

  const toggleToolbar = useCallback(() => {
    setShowFormattingToolbar((prev) => {
      const next = !prev
      if (workspaceId && channelId) writeFormattingToolbarExpanded(workspaceId, channelId, next)
      return next
    })
    editor?.commands.focus()
    if (isMobile) {
      nudgeVirtualKeyboardOpenFromVisualViewport()
      requestAnimationFrame(() => nudgeVirtualKeyboardOpenFromVisualViewport())
    }
  }, [workspaceId, channelId, editor, isMobile])

  // The feed load has no time limit, so the composer takes a pending focus
  // request when it mounts. If the user moved focus while the feed loaded,
  // the composer does not take it.
  useEffect(() => {
    if (!editor || !focusRequest || focusRequest.headingId !== headingId) return
    useChatWindowsStore.getState().consumeWindowFocusRequest(windowId, headingId)
    const active = document.activeElement
    if (!active || active === document.body || active === focusRequest.focusOrigin) {
      editor.commands.focus()
    }
  }, [editor, headingId, focusRequest, windowId])

  const contextValue = useMemo(
    () => ({
      editor,
      replyMessageMemory,
      editMessageMemory,
      commentMessageMemory,
      setEditMsgMemory,
      setReplyMsgMemory,
      setCommentMsgMemory,
      showFormattingToolbar,
      toggleToolbar,
      submitMessage,
      canSend,
      isMobile,
      editorRef,
      isEmojiOnly
    }),
    [
      editor,
      replyMessageMemory,
      editMessageMemory,
      commentMessageMemory,
      setEditMsgMemory,
      setReplyMsgMemory,
      setCommentMsgMemory,
      showFormattingToolbar,
      toggleToolbar,
      submitMessage,
      canSend,
      isMobile,
      isEmojiOnly
    ]
  )

  return (
    <ComposerAttachmentActionsContext.Provider value={attachmentActions}>
      <MessageComposerContext.Provider value={contextValue}>
        <div className={twMerge('flex flex-col', className)}>{children}</div>
      </MessageComposerContext.Provider>
    </ComposerAttachmentActionsContext.Provider>
  )
}

export default MessageComposer

MessageComposer.EditorContent = EditorContent
MessageComposer.Toolbar = Toolbar
MessageComposer.Context = Context
MessageComposer.Actions = Actions
MessageComposer.EmojiButton = EmojiButton
MessageComposer.Input = Input
MessageComposer.ComposerDesktopLayout = ComposerDesktopLayout
MessageComposer.ComposerMobileLayout = ComposerMobileLayout
MessageComposer.ComposerLayout = ComposerLayout
MessageComposer.ComposerEmojiPanel = ComposerEmojiPanel
