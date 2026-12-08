import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import type { Editor } from '@tiptap/core'
import { useEffect, useState } from 'react'

/** Increments only when a ProseMirror transaction edits, adds, or removes headings. */
export function useEditorHeadingRevision(editor: Editor | null | undefined): number {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const onTransaction = ({
      transaction
    }: {
      transaction: Parameters<typeof transactionRequiresTocRebuild>[0]
    }) => {
      if (transactionRequiresTocRebuild(transaction)) {
        setRevision((prev) => prev + 1)
      }
    }
    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
    }
  }, [editor])

  return revision
}
