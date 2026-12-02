import {
  ModalDrawer,
  type ModalDrawerHandle,
  useModalDrawerClose
} from '@components/ui/ModalDrawer'
import { useVisualViewportCssSyncOnFocus } from '@hooks/useVisualViewportCssSyncOnFocus'
import { useSheetStore } from '@stores'
import { useCallback, useRef } from 'react'

import { HistoryCompareBanner } from '../HistoryCompareBanner'
import { HistoryEditorContent } from '../HistoryEditorContent'
import HistorySidebar from '../HistorySidebar'
import { useHistoryCompareDecorations } from '../hooks/useHistoryCompareDecorations'
import { useHistoryEditor } from '../hooks/useHistoryEditor'
import Toolbar from './Toolbar'

function MobileHistorySidebar() {
  const close = useModalDrawerClose()
  return (
    <div className="bg-base-100 z-30 flex h-dvh max-h-dvh w-full max-w-[85%] min-w-[85%] flex-col overflow-hidden">
      <HistorySidebar
        className="bg-base-200 h-full w-full max-w-none min-w-0 border-l-0"
        onClose={close}
        variant="mobile"
      />
    </div>
  )
}

const MobileHistory = () => {
  const drawerRef = useRef<ModalDrawerHandle>(null)
  useHistoryEditor()
  useHistoryCompareDecorations()
  useVisualViewportCssSyncOnFocus(true)

  const openCompareSheet = useCallback(() => {
    drawerRef.current?.uncheck()
    useSheetStore.getState().openSheet('historyCompare')
  }, [])

  return (
    <div className="mobileLayoutRoot pad tiptap history_editor border-base-300 flex min-h-0 w-full flex-col overflow-hidden border-solid">
      <Toolbar onOpenCompareSheet={openCompareSheet} />
      <HistoryCompareBanner />
      <div className="min-h-0 flex-1 overflow-hidden">
        <HistoryEditorContent variant="mobile" />
      </div>
      <ModalDrawer
        ref={drawerRef}
        modalId="mobile_history_panel"
        position="right"
        ariaLabel="Version history">
        <MobileHistorySidebar />
      </ModalDrawer>
    </div>
  )
}

export default MobileHistory
