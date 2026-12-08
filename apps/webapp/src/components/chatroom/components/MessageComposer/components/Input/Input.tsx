import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import { EditorContent } from '@tiptap/react'
import { twMerge } from '@utils/twMerge'

import { useMessageComposer } from '../../hooks/useMessageComposer'

export const Input = ({ className }: { className?: string }) => {
  const { editorRef, editor, isEmojiOnly, isMobile } = useMessageComposer()
  const ctx = useOptionalChatroomContext()
  const windowId = ctx?.windowId ?? 'docked'
  const isFloating = ctx?.surface === 'floating'

  const rowHeight = isMobile ? 'min-h-11' : 'min-h-8'

  let textLeading: string
  if (isMobile) {
    textLeading = isEmojiOnly ? 'text-xl leading-[2.75rem]' : 'text-base leading-[2.75rem]'
  } else if (isEmojiOnly) {
    textLeading = 'text-xl leading-8 sm:text-2xl'
  } else {
    textLeading = 'text-base leading-8'
  }

  return (
    <div
      className={twMerge(
        'text-base-content flex min-w-0 flex-1 items-center self-center',
        rowHeight,
        className
      )}>
      <EditorContent
        data-chatroom-editor="true"
        data-chat-window-id={windowId}
        data-testid="composer-input"
        ref={editorRef}
        className={twMerge(
          'text-base-content w-full overflow-y-auto break-words wrap-anywhere whitespace-pre-line',
          isFloating ? 'max-h-28' : 'max-h-52',
          rowHeight,
          textLeading
        )}
        editor={editor}
        dir="auto"
      />
    </div>
  )
}

Input.displayName = 'Input'
