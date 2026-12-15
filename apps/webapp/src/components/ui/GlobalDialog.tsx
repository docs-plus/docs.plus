import { useHistoryDismiss } from '@hooks/useHistoryDismiss'
import { useStore } from '@stores'
import { useEffect } from 'react'

import { Modal, ModalContent } from './Dialog'

let mountedHosts = 0

/** True when at least one `<GlobalDialog />` host is mounted on the active route. */
export function isGlobalDialogMounted(): boolean {
  return mountedHosts > 0
}

export function GlobalDialog() {
  const config = useStore((state) => state.globalDialog.config)
  const content = useStore((state) => state.globalDialog.content)
  const isOpen = useStore((state) => state.globalDialog.isOpen)
  const closeDialog = useStore((state) => state.closeDialog)
  const dismissible = config.dismissible !== false

  useEffect(() => {
    mountedHosts += 1
    return () => {
      mountedHosts -= 1
    }
  }, [])

  // A `dismissible: false` dialog must survive Back, so it owns no history entry.
  useHistoryDismiss(isOpen && dismissible, closeDialog)

  const handleOpenChange = (open: boolean) => {
    if (!open && dismissible) {
      closeDialog()
    }
  }

  return (
    <Modal open={isOpen} onOpenChange={handleOpenChange} dismissible={dismissible}>
      <ModalContent size={config.size} align={config.align} className={config.className}>
        {content}
      </ModalContent>
    </Modal>
  )
}
