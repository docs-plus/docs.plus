import { isVisitor } from '@components/auth/isVisitor'
import { detectMediaType, type MediaNodeType } from '@docs.plus/extension-hypermultimedia'
import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import { useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { useState } from 'react'

import { addLineBelowHeading, MEDIA_INSERT_REGISTRY } from './mediaInsert'
import { MEDIA_MAX_UPLOAD_BYTES } from './mediaUploadLimits'
import type { MediaTab, UseMediaInsert } from './types'
import { calculateAdaptiveDimensions, uploadMediaFile } from './uploadMediaFile'

/** Preload a URL image so the node carries column-fitted dims (URL images have no intrinsic size). */
const preloadImageDimensions = (src: string): Promise<{ width: number; height: number }> =>
  new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const { width, height } = calculateAdaptiveDimensions(img.width, img.height)
      resolve({ width, height })
    }
    img.onerror = () => resolve({ width: 400, height: 300 })
    img.src = src
  })

export function useMediaInsert(
  editor: Editor | null,
  { onInserted }: { onInserted: () => void }
): UseMediaInsert {
  const docMetadata = useStore((state) => state.settings.metadata)
  const [tab, setTab] = useState<MediaTab>('Embed URL')
  const [url, setUrl] = useState('')
  const [inserting, setInserting] = useState(false)

  // Arbitrary non-empty URLs fall back to `image`: it covers extension-less CDN
  // URLs that `detectMediaType` can't recognize. Empty input detects nothing.
  const detectedType: MediaNodeType | null = url ? (detectMediaType(url) ?? 'image') : null

  const submitUrl = async (): Promise<void> => {
    if (!detectedType || inserting || !editor || !url.trim() || !canDesktopEditorBeEditable())
      return
    setInserting(true)
    try {
      const { insert } = MEDIA_INSERT_REGISTRY[detectedType]
      const payload =
        detectedType === 'image'
          ? { src: url, ...(await preloadImageDimensions(url)) }
          : { src: url }
      if (!canDesktopEditorBeEditable()) return
      addLineBelowHeading(editor)
      const ok = insert(editor, payload)
      if (ok) onInserted()
    } finally {
      setInserting(false)
    }
  }

  const submitFile = (file: File): void => {
    if (!docMetadata || !canDesktopEditorBeEditable()) return
    // Close the panel first so the sign-in prompt takes focus.
    if (isVisitor()) {
      onInserted()
      openInlineSignInDialog()
      return
    }
    // An oversized file is refused, so it must not leave a line behind.
    if (editor && file.size <= MEDIA_MAX_UPLOAD_BYTES) addLineBelowHeading(editor)
    void uploadMediaFile(editor, file, docMetadata)
    onInserted()
  }

  return { tab, setTab, url, setUrl, detectedType, inserting, submitUrl, submitFile }
}
