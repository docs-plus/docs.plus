import { SheetLayout } from '@components/SheetLayout'
import {
  applyBlockStyle,
  BLOCK_STYLES,
  blockStyleLabel,
  readBlockStyle
} from '@components/TipTap/block-style/blockStyle'
import { ContextMenuRowButton } from '@components/ui/ContextMenuRowButton'
import { useResumeEditing } from '@hooks/useResumeEditing'
import { Icons } from '@icons'
import { type SheetDataMap, useSheetStore } from '@stores'

export default function BlockStyleSheet({ data }: { data: SheetDataMap['blockStyle'] }) {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const resumeEditing = useResumeEditing(data.editor)
  const current = blockStyleLabel(readBlockStyle(data.editor))

  return (
    <SheetLayout
      title="Block style"
      onClose={() => {
        closeSheet()
        resumeEditing()
      }}
      bodyClassName="px-1.5 pt-1.5">
      {BLOCK_STYLES.map(({ style, icon: Icon }) => {
        const label = blockStyleLabel(style)
        const selected = label === current
        return (
          <ContextMenuRowButton
            key={label}
            aria-current={selected || undefined}
            disabled={style.kind === 'title'}
            icon={<Icon size={16} aria-hidden />}
            trailing={selected && <Icons.check size={16} className="text-primary" aria-hidden />}
            rowClassName="min-h-12"
            onClick={() => {
              closeSheet()
              if (style.kind !== 'title' && resumeEditing()) applyBlockStyle(data.editor, style)
            }}>
            {label}
          </ContextMenuRowButton>
        )
      })}
    </SheetLayout>
  )
}
