import { SheetLayout } from '@components/SheetLayout'
import { canInsertBlock, INSERT_BLOCKS, insertBlock } from '@components/TipTap/slash/slashMenuCore'
import { ContextMenuRowButton } from '@components/ui/ContextMenuRowButton'
import { useResumeEditing } from '@hooks/useResumeEditing'
import { Icons } from '@icons'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import { type SheetDataMap, useSheetStore } from '@stores'

export default function InsertSheet({ data }: { data: SheetDataMap['insert'] }) {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const resumeEditing = useResumeEditing(data.editor)

  return (
    <SheetLayout
      title="Insert"
      onClose={() => {
        closeSheet()
        resumeEditing()
      }}
      bodyClassName="px-1.5 pt-1.5">
      <ContextMenuRowButton
        icon={<Icons.image size={16} aria-hidden />}
        disabled={!canOpenPadSurface('insertMedia')}
        rowClassName="min-h-12"
        // The opener switches sheets itself, so this one is not closed first.
        onClick={() => openPadSurface('insertMedia', { editor: data.editor })}>
        Media
      </ContextMenuRowButton>
      {INSERT_BLOCKS.map(({ id, label, icon: Icon }) => (
        <ContextMenuRowButton
          key={id}
          icon={<Icon size={16} aria-hidden />}
          disabled={!canInsertBlock(data.editor, id)}
          rowClassName="min-h-12"
          onClick={() => {
            closeSheet()
            if (resumeEditing()) insertBlock(data.editor, id)
          }}>
          {label}
        </ContextMenuRowButton>
      ))}
    </SheetLayout>
  )
}
