import {
  buildCopyToDocContent,
  insertCopyToDocNodes
} from '@components/chatroom/utils/copyChatMediaToDocument'
import { computeSection } from '@components/TipTap/extensions/shared'
import * as toast from '@components/toast'
import { isDocumentEditingLocked } from '@hooks/isDocumentEditingLocked'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useChatStore, useStore } from '@stores'
import { TIPTAP_NODES, TMsgRow, TRANSACTION_META } from '@types'
import { arriveAtHeading } from '@utils/arriveAtHeading'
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

const findChatroomInsertPosition = (
  editor: NonNullable<ReturnType<typeof useStore.getState>['settings']['editor']['instance']>,
  headingId: string
): number | null => {
  const { doc } = editor.state
  let headingPos: number | null = null
  let headingLevel = 1
  let headingChildIndex = -1
  let offset = 0

  for (let i = 0; i < doc.content.childCount; i++) {
    const child = doc.content.child(i)
    const pos = offset
    offset += child.nodeSize

    if (
      child.type.name === TIPTAP_NODES.HEADING_TYPE &&
      (child.attrs['toc-id'] as string) === headingId
    ) {
      headingPos = pos
      headingLevel = child.attrs.level as number
      headingChildIndex = i
      break
    }
  }

  if (headingPos === null || headingChildIndex < 0) return null

  const section = computeSection(doc, headingPos, headingLevel, headingChildIndex)

  let insertPosition = headingPos + doc.content.child(headingChildIndex).nodeSize
  let contentOffset = insertPosition
  for (let j = headingChildIndex + 1; j < doc.content.childCount; j++) {
    const child = doc.content.child(j)
    if (contentOffset >= section.to) break
    if (child.type.name === TIPTAP_NODES.HEADING_TYPE) break
    contentOffset += child.nodeSize
    insertPosition = contentOffset
  }

  return insertPosition
}

export const useCopyMessageToDocHandler = () => {
  const docMetadata = useStore((state) => state.settings.metadata)
  // The open room's heading. A channel id is not a toc-id (#402).
  const headingId = useChatStore((state) => state.chatRoom.headingId)

  const copyMessageToDocHandler = useCallback(
    (message: TMsgRow) => {
      const editor = useStore.getState().settings.editor.instance
      if (!message || !editor || !headingId || isDocumentEditingLocked()) return

      const insertPosition = findChatroomInsertPosition(editor, headingId)
      if (insertPosition == null) return

      void (async () => {
        try {
          const paragraphNode = createParagraphNodeJson(message)
          const mediaNodes = await buildCopyToDocContent(message, docMetadata ?? undefined)
          if (isDocumentEditingLocked() || editor.isDestroyed) return

          // Recompute offset after the async media upload in case peers edited or removed the section.
          const freshInsertPosition = findChatroomInsertPosition(editor, headingId)
          if (freshInsertPosition == null) {
            toast.Error('This heading was removed from the document')
            return
          }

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
            const path = useChatStore.getState().chatRoom.headingPath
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
    [headingId, docMetadata]
  )

  return {
    copyMessageToDocHandler
  }
}
