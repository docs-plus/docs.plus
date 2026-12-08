import { usePopoverState } from '@components/ui/Popover'
import { isDocumentEditingLocked } from '@utils/documentAccessPolicy'
import { useEffect } from 'react'

export type PopoverOpenRequest = {
  /** True while the host popover is mounted to take the request. */
  canRequest: () => boolean
  request: () => void
  /** Mount inside the host `Popover` so an outside trigger opens that same panel. */
  Listener: () => null
}

function createPopoverOpenRequest(canOpen?: () => boolean): PopoverOpenRequest {
  let open: (() => void) | null = null

  function Listener() {
    const { setOpen } = usePopoverState()

    useEffect(() => {
      const openPanel = () => setOpen(true)
      open = openPanel
      return () => {
        if (open === openPanel) open = null
      }
    }, [setOpen])

    return null
  }

  return {
    canRequest: () => open !== null && (!canOpen || canOpen()),
    request: () => {
      if (canOpen && !canOpen()) return
      open?.()
    },
    Listener
  }
}

// Kept apart from `EditorToolbar` and `PadTitle` so slash items and command jump
// do not pull toolbar or header bundles.
export const insertMediaOpenRequest = createPopoverOpenRequest(() => !isDocumentEditingLocked())
export const filterOpenRequest = createPopoverOpenRequest()
export const shareOpenRequest = createPopoverOpenRequest()
