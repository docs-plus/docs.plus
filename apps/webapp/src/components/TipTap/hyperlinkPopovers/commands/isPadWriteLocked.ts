import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { isDocumentEditingLocked } from '@utils/documentAccessPolicy'

/** The pad lock must not block the chat composer: comment-only users still post links there. */
export const isPadWriteLocked = (editor: Editor): boolean =>
  editor === useStore.getState().settings.editor.instance && isDocumentEditingLocked()
