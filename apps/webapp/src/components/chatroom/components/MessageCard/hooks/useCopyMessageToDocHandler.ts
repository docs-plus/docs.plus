import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import {
  buildCopyToDocContent,
  insertCopyToDocNodes
} from '@components/chatroom/utils/copyChatMediaToDocument'
import { findHeadingSection } from '@components/chatroom/utils/headingSection'
import * as toast from '@components/toast'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import {
  DOCKED_WINDOW_ID,
  selectDockedHeadingId,
  selectDocumentId,
  selectWindowById,
  useChatWindowsStore,
  useStore
} from '@stores'
import { TIPTAP_NODES, TMsgRow, TRANSACTION_META } from '@types'
import { isDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { arriveAtHeading } from '@utils/padHeadingNavigation'
import { useCallback } from 'react'

const createParagraphNodeJson = (message: TMsgRow) => {
  const workspaceId = selectDocumentId(useStore.getState())
  const linkId = message.channel_id || workspaceId
  // The caller's catch shows this; a link with an empty room would open no chat.
  if (!linkId) throw new Error('This message has no chat room to link to')
  // Root-relative, so the stored link survives a host change.
  const messageUrl = padUrl.link({ kind: 'chat', linkId, messageId: message.id }, 'path')

  const messageOwner = message.user_details?.username || message.user_details?.full_name
  const messageContent = message.content?.trim() || ''
  const messageCreatedAt = new Date(message.created_at).toLocaleString('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })

  const newContent: Record<string, unknown>[] = [
    {
      type: TIPTAP_NODES.TEXT_TYPE,
      marks: [
        {
          type: TIPTAP_NODES.HYPERLINK_TYPE,
          attrs: {
            id: null,
            href: messageUrl,
            target: '_blank',
            class: null
          }
        }
      ],
      text: `💬 ${messageCreatedAt} ${messageOwner}: `
    }
  ]

  // ProseMirror rejects empty text nodes: `schema.text('')` throws "Invalid JSON
  // content". Append the body only when present, because media-only messages carry
  // no text. A voice note is one example.
  if (messageContent) {
    newContent.push({
      type: TIPTAP_NODES.TEXT_TYPE,
      text: messageContent
    })
  }

  return {
    type: TIPTAP_NODES.PARAGRAPH_TYPE,
    content: newContent
  }
}

export const useCopyMessageToDocHandler = () => {
  const chatroomCtx = useOptionalChatroomContext()
  const windowId = chatroomCtx?.windowId ?? DOCKED_WINDOW_ID
  const docMetadata = useStore((state) => state.settings.metadata)
  const dockedHeadingId = useChatWindowsStore(selectDockedHeadingId)
  const headingId = chatroomCtx?.headingId || dockedHeadingId

  const copyMessageToDocHandler = useCallback(
    (message: TMsgRow) => {
      const editor = useStore.getState().settings.editor.instance
      if (!message || !editor || !headingId || isDocumentEditingLocked()) return

      const match = findHeadingSection(editor.state.doc, headingId)
      if (!match) return

      void (async () => {
        try {
          const paragraphNode = createParagraphNodeJson(message)
          const mediaNodes = await buildCopyToDocContent(message, docMetadata ?? undefined)
          if (isDocumentEditingLocked() || editor.isDestroyed) return

          // Recompute offset after the async media upload in case peers edited or removed the section.
          const freshMatch = findHeadingSection(editor.state.doc, headingId)
          if (!freshMatch) {
            toast.Error('This heading was removed from the document')
            return
          }
          const freshInsertPosition = freshMatch.directContentEnd

          const isFullChat =
            !useStore.getState().settings.editor.isMobile &&
            useDesktopPadGeometry.getState().effectiveLayout === 'full'

          insertCopyToDocNodes(editor, freshInsertPosition, paragraphNode, mediaNodes, {
            focus: !isFullChat
          })
          editor
            .chain()
            .command(({ tr }) => {
              tr.setMeta(TRANSACTION_META.COPY_TO_DOC, true)
              return true
            })
            .run()

          if (isFullChat) {
            const path =
              selectWindowById(useChatWindowsStore.getState(), windowId)?.headingPath ?? []
            const headingTitle = path.length > 0 ? path[path.length - 1]?.text : ''
            toast.Success(headingTitle ? `Copied to “${headingTitle}”` : 'Copied to document', {
              actionLabel: 'View in doc',
              onAction: () =>
                headingChat.setLayout('reveal-document', {
                  focusMain: 'always',
                  afterReveal: () => arriveAtHeading(headingId, { unfoldSelf: true })
                })
            })
            return
          }

          toast.Success('Copied to document')
        } catch (error: unknown) {
          console.error('[copy-to-doc]', error)
          toast.Error(error instanceof Error ? error.message : 'Failed to copy to document')
        }
      })()
    },
    [headingId, docMetadata, windowId]
  )

  return {
    copyMessageToDocHandler
  }
}
