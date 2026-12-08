import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import {
  findHeadingSection,
  resolveActiveHeadingId
} from '@components/chatroom/utils/headingSection'
import { headingChat } from '@services/headingChat'
import { useChatStore, useStore } from '@stores'
import { TIPTAP_NODES, TMsgRow, TRANSACTION_META } from '@types'
import { isDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { useCallback } from 'react'

const emptyParagraphs = Array(5).fill({
  type: TIPTAP_NODES.PARAGRAPH_TYPE
})

const createHeadingNodeJson = (messageContent: string, headingLevel: number) => {
  return [
    {
      type: TIPTAP_NODES.HEADING_TYPE,
      attrs: { level: Math.min(headingLevel, 6) },
      content: [{ type: TIPTAP_NODES.TEXT_TYPE, text: messageContent }]
    },
    ...emptyParagraphs
  ]
}

export const useReplyInThreadHandler = () => {
  const chatroomCtx = useOptionalChatroomContext()
  const dockedHeadingId = useChatStore((state) => state.chatRoom.headingId)
  const activeHeadingId = resolveActiveHeadingId(chatroomCtx?.headingId, dockedHeadingId)

  const replyInThreadHandler = useCallback(
    (message: TMsgRow) => {
      if (isDocumentEditingLocked()) return
      const editor = useStore.getState().settings.editor.instance
      if (!editor || editor.isDestroyed || !message) return

      const messageContent = message.content?.trim() || ''
      const { doc } = editor.state
      const match = activeHeadingId ? findHeadingSection(doc, activeHeadingId) : null

      const insertPosition = match ? match.sectionTo : doc.content.size || 0
      const newNodes = createHeadingNodeJson(messageContent, match ? match.level + 1 : 1)

      editor
        .chain()
        .focus()
        .insertContentAt(insertPosition, newNodes, { updateSelection: true })
        .command(({ tr }) => {
          tr.setMeta(TRANSACTION_META.RENDER_TOC, true)
          return true
        })
        .run()

      setTimeout(() => {
        if (editor.isDestroyed) return
        const { doc } = editor.state
        let newHeadingId: string | null = null

        const searchStart = Math.max(0, insertPosition - 10)
        const searchEnd = Math.min(doc.content.size, insertPosition + messageContent.length + 100)

        doc.nodesBetween(searchStart, searchEnd, (node) => {
          if (
            node.type.name === TIPTAP_NODES.HEADING_TYPE &&
            node.textContent.trim() === messageContent &&
            node.attrs['toc-id']
          ) {
            newHeadingId = node.attrs['toc-id']
            return false
          }
        })

        if (newHeadingId) {
          headingChat.open({ kind: 'heading', headingId: newHeadingId })
        }
      }, 150)
    },
    [activeHeadingId]
  )

  return {
    replyInThreadHandler
  }
}
