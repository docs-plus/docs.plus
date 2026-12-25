import { useMergeRefs } from '@floating-ui/react'
import React from 'react'

import ToolbarButton from './ToolbarButton'

type AnchorToolbarButtonProps = React.ComponentProps<typeof ToolbarButton> & {
  /** Hands the button out, so a popover can anchor on it. */
  onElement?: (element: HTMLButtonElement | null) => void
}

/** A menu trigger that another surface also anchors on. */
const AnchorToolbarButton = React.forwardRef<HTMLButtonElement, AnchorToolbarButtonProps>(
  ({ onElement, ...props }, ref) => (
    <ToolbarButton {...props} ref={useMergeRefs([ref, onElement])} />
  )
)
AnchorToolbarButton.displayName = 'AnchorToolbarButton'

export default AnchorToolbarButton
