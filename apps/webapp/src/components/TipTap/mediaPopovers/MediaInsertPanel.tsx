import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { usePopoverState } from '@components/ui/Popover'
import { selectDesktopEditorEditable } from '@services/desktopReadingMode'
import { useAuthStore, useStore } from '@stores'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { useEffect, useRef } from 'react'

import { MEDIA_INSERT_TABS } from './mediaInsert'
import MediaUploadDropzone from './MediaUploadDropzone'
import MediaUrlField from './MediaUrlField'
import { useMediaInsert } from './useMediaInsert'

const MediaInsertPanel = () => {
  const editor = useStore((state) => state.settings.editor.instance)
  const callerUserId = useAuthStore(selectCallerUserId)
  const canEdit = useStore((state) => selectDesktopEditorEditable(state.settings, callerUserId))
  const disabled = !canEdit
  const { close } = usePopoverState()
  const { tab, setTab, url, setUrl, detectedType, inserting, submitUrl, submitFile } =
    useMediaInsert(editor ?? null, { onInserted: close })
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (disabled) return
    const timer = setTimeout(() => inputRef.current?.focus(), 200)
    return () => clearTimeout(timer)
  }, [tab, disabled])

  return (
    <PanelSurfaceShell variant="popover" title="Insert media">
      <PanelTabBar tabs={MEDIA_INSERT_TABS} activeTab={tab} onSelect={setTab} />
      <div role="tabpanel" aria-label={tab} className="flex flex-col gap-3 p-3">
        {tab === 'Embed URL' ? (
          <MediaUrlField
            ref={inputRef}
            value={url}
            onChange={setUrl}
            onSubmit={submitUrl}
            detectedType={detectedType}
            loading={inserting}
            disabled={disabled}
          />
        ) : (
          <MediaUploadDropzone onFile={submitFile} disabled={disabled} />
        )}
      </div>
    </PanelSurfaceShell>
  )
}

export default MediaInsertPanel
