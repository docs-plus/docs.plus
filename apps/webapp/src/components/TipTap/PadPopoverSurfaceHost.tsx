import { usePopoverState } from '@components/ui/Popover'
import { type PadSurfaceId, usePadSurfaceHost } from '@services/padSurfaceOpener'

type UncontrolledPopoverSurface = Exclude<PadSurfaceId, 'presentQr'>

interface PadPopoverSurfaceHostProps {
  surface: UncontrolledPopoverSurface
}

/**
 * Mounts inside an uncontrolled `<Popover>` (such as `EditorToolbar` panels) so outside
 * triggers open that popover through `padSurfaceOpener`.
 */
export function PadPopoverSurfaceHost({ surface }: PadPopoverSurfaceHostProps): null {
  const { setOpen } = usePopoverState()
  usePadSurfaceHost(surface, () => setOpen(true))
  return null
}
