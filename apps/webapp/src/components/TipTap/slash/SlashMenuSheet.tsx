import { SheetLayout } from '@components/SheetLayout'
import { useResumeEditing } from '@components/TipTap/toolbar/mobile/useResumeEditing'
import { type SheetDataMap, useSheetStore } from '@stores'
import { useEffect } from 'react'

import SlashMenuList from './SlashMenuList'

/** Phone host. The sheet opts out of the focus trap, so the editor keeps focus and the keyboard. */
export default function SlashMenuSheet({ data }: { data: SheetDataMap['slashMenu'] }) {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const { editor } = data
  const resumeEditing = useResumeEditing(editor)

  // The sheet covers the lower pad, so the typed line moves to the top of the scroller, again after a
  // keyboard return scrolls it back. Set `scrollTop`: iOS applies a `scrollBy` delta twice.
  useEffect(() => {
    const lift = () => {
      if (editor.isDestroyed) return
      const scroller = editor.view.dom.closest('.editorWrapper')
      if (!scroller) return
      const { top } = editor.view.coordsAtPos(editor.state.selection.from)
      scroller.scrollTop += top - scroller.getBoundingClientRect().top - 12
    }
    let timer: number | undefined
    const liftSoon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(lift, 400)
    }
    lift()
    window.visualViewport?.addEventListener('resize', liftSoon)
    return () => {
      window.clearTimeout(timer)
      window.visualViewport?.removeEventListener('resize', liftSoon)
    }
  }, [editor])

  return (
    // The keyboard stays up, so `dvh` is too tall: fit the visible viewport and leave 9rem for the
    // grabber, the title bar and the typed line. A short landscape viewport keeps a usable list.
    <SheetLayout
      title="Insert & format"
      onClose={() => {
        closeSheet()
        resumeEditing()
      }}
      className="max-h-[min(85dvh,max(10rem,calc(var(--visual-viewport-height,100dvh)-9rem)))]">
      {/* Safari's keyboard checkmark leaves edit mode but not the sheet, and a pick is refused
          there. Editing comes back inside the tap, before the row runs. */}
      <div
        onClickCapture={() => {
          if (!editor.isEditable) resumeEditing()
        }}>
        <SlashMenuList editor={editor} variant="sheet" className="px-2" />
      </div>
    </SheetLayout>
  )
}
