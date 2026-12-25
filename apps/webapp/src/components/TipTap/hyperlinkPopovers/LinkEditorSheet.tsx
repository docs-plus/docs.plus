import { useResumeEditing } from '@components/TipTap/toolbar/mobile/useResumeEditing'
import { type SheetDataMap, useSheetStore, useStore } from '@stores'
import { useState } from 'react'

import { HyperlinkEditor } from './components/HyperlinkEditor'

interface LinkEditorSheetProps {
  data: SheetDataMap['linkEditor']
}

/** Mobile bottom-sheet wrapper. Editor is threaded through the sheet payload (set by the create/edit mobile adapters from `opts.editor`); no global reads. */
const LinkEditorSheet = ({ data: payload }: LinkEditorSheetProps) => {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const resumeEditing = useResumeEditing(payload.editor)
  // Read at open. The link preview reaches this sheet from read mode, where X must not edit.
  const [wasEditing] = useState(() => useStore.getState().settings.editor.isEditable)

  return (
    <HyperlinkEditor
      mode={payload.mode}
      variant="mobile"
      editor={payload.editor}
      initialHref={payload.initialHref}
      initialText={payload.initialText}
      validate={payload.validate}
      onApply={(result) => {
        const applied = payload.onSubmit(result)
        if (applied !== false) closeSheet()
        return applied
      }}
      onRemove={
        payload.onRemove &&
        (() => {
          const removed = payload.onRemove?.()
          if (removed !== false) closeSheet()
          return removed
        })
      }
      onBack={payload.onBack}
      onClose={() => {
        closeSheet()
        if (wasEditing) resumeEditing()
      }}
    />
  )
}

export default LinkEditorSheet
