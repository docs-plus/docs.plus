import { blockStyleLabel, readBlockStyle } from '@components/TipTap/block-style/blockStyle'
import useReRenderOnEditorTransaction from '@hooks/useReRenderOnEditorTransaction'
import { Icons } from '@icons'
import { selectPadOwnsKeyboard, useChatWindowsStore, useSheetStore, useStore } from '@stores'
import { commentOnEditorSelection } from '@utils/commentOnEditorSelection'
import { releasePadEditMode } from '@utils/releasePadEditMode'
import React, { useEffect, useRef, useState } from 'react'

import ToolbarButton from '../ToolbarButton'
import FormatSelection from './FormatSelection'

const FORMAT_PANEL_ID = 'mobile-format-panel'

/** Every main-row control is 44px to meet the mobile touch target; icons keep one optical weight. */
const MAIN_ROW_BTN = 'min-h-11 min-w-11 touch-manipulation'

/** Gap kept between the caret and the panel's top edge when auto-scrolling it into view. */
const CARET_BREATHING_PX = 20

const ToolbarMobile = () => {
  const [isFormatSelectionVisible, setIsFormatSelectionVisible] = useState(false)
  const editor = useStore((state) => state.settings.editor.instance)
  const isEditable = useStore((state) => state.settings.editor.isEditable)
  const isKeyboardOpen = useStore((state) => state.isKeyboardOpen)
  // Without this the toolbar renders pad controls under the chat and steals height.
  const padOwnsKeyboard = useChatWindowsStore(selectPadOwnsKeyboard)

  // Keep format-button is-active / aria-pressed live. The pad editor doesn't re-render this tree
  // on selection change, so without this hook the highlights go stale as the caret moves.
  useReRenderOnEditorTransaction(editor)

  // The panel lifts by its own height purely in CSS (`-translate-y-full`), so no measured state is
  // needed. These refs are read on demand below for the one-shot caret-scroll math.
  const mainRowRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isEditable) {
      setIsFormatSelectionVisible(false)
    }
  }, [isEditable])

  if (!editor || !isEditable || !isKeyboardOpen || !padOwnsKeyboard) return null

  const blockStyle = readBlockStyle(editor)
  const isTitle = blockStyle.kind === 'title'
  // The full name does not fit the 112px picker.
  const blockStyleName = isTitle ? 'Title' : blockStyleLabel(blockStyle)

  // The keyboard closes; the sheet brings edit mode back at the same selection.
  const openEditorSheet = (sheet: 'blockStyle' | 'insert') => {
    releasePadEditMode()
    useSheetStore.getState().openSheet(sheet, { editor })
  }

  const toggleFormatSelection = (event: React.TouchEvent | React.MouseEvent) => {
    event.stopPropagation()

    const willOpen = !isFormatSelectionVisible
    setIsFormatSelectionVisible(willOpen)

    if (willOpen) {
      requestAnimationFrame(() => {
        const editorWrapper = document.querySelector('.editorWrapper')
        const selection = window.getSelection()
        if (!editorWrapper || !selection?.rangeCount) return

        const range = selection.getRangeAt(0)
        const caretRect = range.getBoundingClientRect()
        const wrapperRect = editorWrapper.getBoundingClientRect()
        const obstructionPx =
          (panelRef.current?.offsetHeight ?? 0) + (mainRowRef.current?.offsetHeight ?? 0)
        const visibleBottom = wrapperRect.bottom - obstructionPx

        if (caretRect.bottom > visibleBottom) {
          editorWrapper.scrollTop += caretRect.bottom - visibleBottom + CARET_BREATHING_PX
        }
      })
    }
  }

  const stayFocused = (event: React.TouchEvent | React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    editor.view.focus()
  }

  return (
    <div
      className="tiptap-toolbar-mobile relative motion-safe:animate-[doc-content-in_180ms_ease-out_both]"
      onTouchEnd={stayFocused}>
      <FormatSelection
        rootRef={panelRef}
        id={FORMAT_PANEL_ID}
        isVisible={isFormatSelectionVisible}
        editor={editor}
      />
      <div
        ref={mainRowRef}
        className="tiptap-toolbar-mobile__main bg-base-100 relative z-10 flex h-14 items-center justify-around gap-1">
        <ToolbarButton
          shape={null}
          aria-label={`Block style: ${blockStyleName}`}
          aria-haspopup="dialog"
          disabled={isTitle}
          className="h-11 min-h-11 w-28 touch-manipulation gap-1 px-0 text-sm font-medium [--btn-rest-fg:var(--color-base-content)]"
          onPress={(e) => {
            e.stopPropagation()
            openEditorSheet('blockStyle')
          }}>
          <span className="truncate">{blockStyleName}</span>
          <Icons.chevronDown size={14} className="shrink-0" aria-hidden />
        </ToolbarButton>

        <ToolbarButton
          aria-label="Text formatting"
          aria-expanded={isFormatSelectionVisible}
          aria-controls={FORMAT_PANEL_ID}
          isActive={isFormatSelectionVisible}
          className={MAIN_ROW_BTN}
          onPress={toggleFormatSelection}>
          <Icons.textFormat size={20} className="stroke-[1.75]" />
        </ToolbarButton>

        <ToolbarButton
          editor={editor}
          type="hyperlink"
          aria-label="Link"
          className={MAIN_ROW_BTN}
          onPress={(e) => {
            e.stopPropagation()
            editor.chain().focus().openCreateHyperlinkPopover().run()
          }}>
          <Icons.link size={20} className="stroke-[1.75]" />
        </ToolbarButton>

        <ToolbarButton
          aria-label="Comment"
          className={MAIN_ROW_BTN}
          onPress={(e) => {
            e.stopPropagation()
            commentOnEditorSelection(editor, { scroll: true })
          }}>
          <Icons.comment size={20} className="stroke-[1.75]" />
        </ToolbarButton>

        <ToolbarButton
          aria-label="Insert"
          aria-haspopup="dialog"
          className={MAIN_ROW_BTN}
          onPress={(e) => {
            e.stopPropagation()
            openEditorSheet('insert')
          }}>
          <Icons.plus size={20} className="stroke-[1.75]" />
        </ToolbarButton>
      </div>
    </div>
  )
}

export default ToolbarMobile
