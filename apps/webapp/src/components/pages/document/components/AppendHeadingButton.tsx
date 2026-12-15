import Button from '@components/ui/Button'
import { useModal } from '@components/ui/ModalDrawer'
import { Icons } from '@icons'
import {
  canDesktopEditorBeEditable,
  selectDesktopEditorEditable
} from '@services/desktopReadingMode'
import { useAuthStore, useStore } from '@stores'
import { TIPTAP_NODES } from '@types'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { scrollToHeading } from '@utils/padHeadingNavigation'
import React, { useCallback } from 'react'

const SCROLL_DELAY_MS = 150
const FOCUS_DELAY_MS = 200
const CONTENT_POSITION_OFFSET = 2
const SEARCH_RANGE_BUFFER = 10

const handlePostInsertionActions = async (editor: any, selectionPos: number): Promise<void> => {
  try {
    await new Promise((resolve) => setTimeout(resolve, SCROLL_DELAY_MS))

    const { doc } = editor.state
    const insertPosition = selectionPos + CONTENT_POSITION_OFFSET
    const newHeadingId = findNewHeadingId(doc, insertPosition)

    if (newHeadingId) {
      scrollToHeading(newHeadingId)
      await new Promise((resolve) => setTimeout(resolve, FOCUS_DELAY_MS))
      editor?.commands.focus(insertPosition)
    }
  } catch (error) {
    console.error('Error handling post-insertion actions:', error)
  }
}

const findNewHeadingId = (doc: any, insertPosition: number): string | null => {
  let headingId: string | null = null
  const searchStart = Math.max(0, insertPosition - SEARCH_RANGE_BUFFER)
  const searchEnd = Math.min(doc.content.size, insertPosition + SEARCH_RANGE_BUFFER)

  doc.nodesBetween(searchStart, searchEnd, (node: any) => {
    if (node.type.name === TIPTAP_NODES.HEADING_TYPE && node.attrs?.['toc-id']) {
      headingId = node.attrs['toc-id']
      return false
    }
  })

  return headingId
}

const AppendHeadingButton = ({ className }: { className: string }) => {
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canEdit = useStore((state) => selectDesktopEditorEditable(state.settings, callerUserId))
  const closeModal = useModal()?.close

  const appendHeadingToEnd = useCallback(() => {
    const editor = useStore.getState().settings.editor.instance
    if (!editor) return
    // insertContentAt mutates even a non-editable editor, so bail before it
    // when read-only enforcement, content-fork freeze, or desktop Viewing mode blocks edits.
    if (!canDesktopEditorBeEditable()) return

    const emptyParagraphs = Array(5).fill({
      type: TIPTAP_NODES.PARAGRAPH_TYPE
    })

    const jsonNode = [
      {
        type: TIPTAP_NODES.HEADING_TYPE,
        attrs: { level: 1 }
      },
      ...emptyParagraphs
    ]

    const selectionPos = editor.state.doc.content.size

    editor.commands.insertContentAt(selectionPos, jsonNode)
    if (isMobile) closeModal?.()

    const divProseMirror = document.querySelector('.tiptap.ProseMirror') as HTMLElement
    divProseMirror.setAttribute('contenteditable', 'true')
    useStore.getState().setWorkspaceEditorSetting('isEditable', true)
    editor?.setEditable(true)

    handlePostInsertionActions(editor, selectionPos)
  }, [isMobile, closeModal])

  if (!canEdit) return null

  return (
    <div className={`p-3 ${className}`}>
      <Button
        variant="primary"
        btnStyle="outline"
        size="sm"
        shape="block"
        onClick={appendHeadingToEnd}
        startIcon={Icons.plus}
        aria-label="Add headings"
        tooltip="Add headings"
      />
    </div>
  )
}

export default AppendHeadingButton
