import * as toast from '@components/toast'
import { Editor } from '@tiptap/react'
import { copyRichContentToClipboard, copyToClipboard } from '@utils/clipboard'
import { useCallback, useRef, useState } from 'react'

/**
 * Copies the full editor document to the clipboard as rich HTML + plain text, with
 * plain-text fallback. Safe to invoke imperatively from menus and Command jump.
 */
export async function copyDocumentAsRichText(
  editor: Editor | null | undefined,
  options?: { notifySuccess?: boolean }
): Promise<boolean> {
  if (!editor || editor.isDestroyed) return false

  try {
    const htmlContent = editor.getHTML()
    const textContent = editor.getText()

    const success = await copyRichContentToClipboard(htmlContent, textContent)

    // It already tried plain text, so there is nothing left to fall back to.
    if (!success) {
      toast.Error('Failed to copy document')
      return false
    }

    if (options?.notifySuccess) toast.Success('Copied as rich text')
    return true
  } catch (error) {
    console.error('Failed to copy document to clipboard:', error)
    try {
      const textContent = editor.getText()
      if (!(await copyToClipboard(textContent))) throw new Error('Plain-text copy failed')
      if (options?.notifySuccess) toast.Success('Copied document text')
      return true
    } catch {
      toast.Error('Failed to copy document')
      return false
    }
  }
}

const useCopyDocumentToClipboard = (editor: Editor | null) => {
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)

  const copyDocumentToClipboard = useCallback(async () => {
    if (!editor) return

    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current)
    }

    const ok = await copyDocumentAsRichText(editor)
    if (ok) {
      setCopied(true)
      timeoutRef.current = setTimeout(() => {
        setCopied(false)
      }, 2000)
    }
  }, [editor])

  return { copyDocumentToClipboard, copied }
}

export default useCopyDocumentToClipboard
