import { selectDockedHeadingId, useChatWindowsStore } from '@stores'
import { AnimatePresence } from 'motion/react'
import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'

import {
  handleComposerLinkDialogPopState,
  useComposerLinkDialogStore
} from '../../stores/composerLinkDialogStore'
import { ComposerLinkEditorDialog } from './ComposerLinkEditorDialog'
import { ComposerLinkPreviewDialog } from './ComposerLinkPreviewDialog'

export function ComposerLinkDialogHost() {
  const { phase, preview, create, edit, removeLink, openEditFromPreview, save, cancel } =
    useComposerLinkDialogStore(
      useShallow((s) => ({
        phase: s.phase,
        preview: s.preview,
        create: s.create,
        edit: s.edit,
        removeLink: s.removeLink,
        openEditFromPreview: s.openEditFromPreview,
        save: s.save,
        cancel: s.cancel
      }))
    )
  const form = phase === 'create' ? create : phase === 'edit' ? edit : null
  const headingId = useChatWindowsStore(selectDockedHeadingId)
  const isChatroomOpen = useChatWindowsStore((s) => s.mobilePaneMode !== 'closed')

  useEffect(() => {
    const onPopState = () => handleComposerLinkDialogPopState()
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
      useComposerLinkDialogStore.getState().close()
    }
  }, [])

  useEffect(() => {
    return () => useComposerLinkDialogStore.getState().close()
  }, [headingId])

  useEffect(() => {
    if (!isChatroomOpen) useComposerLinkDialogStore.getState().close()
  }, [isChatroomOpen])

  return (
    <AnimatePresence>
      {phase === 'preview' && preview && (
        <ComposerLinkPreviewDialog
          key="preview"
          href={preview.href}
          onRemove={removeLink}
          onClose={cancel}
          onEdit={openEditFromPreview}
        />
      )}
      {form && (
        <ComposerLinkEditorDialog
          key={phase}
          initialHref={form.initialHref}
          initialText={form.initialText}
          validate={form.validate}
          onSave={save}
          onCancel={cancel}
        />
      )}
    </AnimatePresence>
  )
}
