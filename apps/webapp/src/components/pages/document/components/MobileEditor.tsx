import useEditableDocControl from '@components/pages/document/hooks/useEditableDocControl'
import { useHeadingScrollSpy } from '@components/toc/hooks/useHeadingScrollSpy'
import { useUnreadSync } from '@hooks/useUnreadSync'
import { memo, useRef } from 'react'

import EditorContent from './EditorContent'
import { PAD_MAIN_ID } from './SkipToPadMain'

// Isolated leaf so chat unread ticks never re-render MobileEditor.
// ProseMirror `.ha-chat-btn` widgets (CSS ::before); TOC uses React UnreadBadge.
const UnreadSyncBridge = memo(function UnreadSyncBridge() {
  useUnreadSync()
  return null
})

const Editor = () => {
  const editorWrapperRef = useRef<HTMLElement>(null)

  useEditableDocControl()

  useHeadingScrollSpy(editorWrapperRef)

  return (
    <main
      ref={editorWrapperRef}
      id={PAD_MAIN_ID}
      tabIndex={-1}
      className="editor editorWrapper scrollbar-custom relative flex min-h-0 w-full max-w-full flex-1 scrollbar-thin flex-col justify-start overflow-y-auto scroll-smooth outline-none">
      {/* 16px is the --tiptap-inline-pad-end of _mobile.scss. The bones need it from this
          class; on the loaded editor it repeats the SCSS value. */}
      <EditorContent className="pr-4" />
      <UnreadSyncBridge />
    </main>
  )
}

export default Editor
