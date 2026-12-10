import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import type { Editor } from '@tiptap/core'
import throttle from 'lodash/throttle'
import { useEffect, useState } from 'react'

const HEADING_REVISION_THROTTLE_MS = 150

/** Increments only when a ProseMirror transaction edits, adds, or removes headings. */
export function useEditorHeadingRevision(editor: Editor | null | undefined): number {
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const bump = throttle(() => setRevision((prev) => prev + 1), HEADING_REVISION_THROTTLE_MS, {
      leading: true,
      trailing: true
    })
    const onTransaction = ({
      transaction
    }: {
      transaction: Parameters<typeof transactionRequiresTocRebuild>[0]
    }) => {
      if (transactionRequiresTocRebuild(transaction)) {
        bump()
      }
    }
    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
      bump.cancel()
    }
  }, [editor])

  return revision
}
