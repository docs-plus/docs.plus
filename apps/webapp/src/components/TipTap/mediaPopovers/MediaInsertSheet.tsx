import { SheetLayout } from '@components/SheetLayout'
import { useResumeEditing } from '@components/TipTap/toolbar/mobile/useResumeEditing'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { type SheetDataMap, useAuthStore, useSheetStore, useStore } from '@stores'
import { selectCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { sheetBodyPadClassName } from '@utils/sheetBodyPadding'

import { MEDIA_INSERT_TABS } from './mediaInsert'
import MediaUploadDropzone from './MediaUploadDropzone'
import MediaUrlField from './MediaUrlField'
import { useMediaInsert } from './useMediaInsert'

export default function MediaInsertSheet({ data }: { data: SheetDataMap['mediaInsert'] }) {
  const closeSheet = useSheetStore((s) => s.closeSheet)
  const resumeEditing = useResumeEditing(data.editor)
  const callerUserId = useAuthStore(selectCallerUserId)
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const { tab, setTab, url, setUrl, detectedType, inserting, submitUrl, submitFile } =
    useMediaInsert(data.editor, { onInserted: closeSheet })

  return (
    <SheetLayout
      title="Media"
      onClose={() => {
        closeSheet()
        resumeEditing()
      }}>
      <PanelTabBar tabs={MEDIA_INSERT_TABS} activeTab={tab} onSelect={setTab} />
      <div
        role="tabpanel"
        aria-label={tab}
        className={`flex flex-col gap-4 pt-1 ${sheetBodyPadClassName}`}>
        {tab === 'Embed URL' ? (
          <MediaUrlField
            value={url}
            onChange={setUrl}
            onSubmit={submitUrl}
            detectedType={detectedType}
            loading={inserting}
            disabled={editingLocked}
          />
        ) : (
          <MediaUploadDropzone onFile={submitFile} disabled={editingLocked} />
        )}
      </div>
    </SheetLayout>
  )
}
