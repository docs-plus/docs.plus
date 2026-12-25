import { useEffect, useLayoutEffect, useRef } from 'react'

import { usePopoverContext } from './Popover'

/**
 * Anchors a popover on another element while its own trigger is hidden. The trigger stays
 * mounted: a changed DOM reference makes the focus manager close the open panel.
 */
export const FoldedPopoverAnchor = ({ element }: { element: HTMLElement | null }) => {
  const { refs } = usePopoverContext()

  useLayoutEffect(() => {
    if (!element) return
    refs.setPositionReference(element)
    return () => refs.setPositionReference(refs.domReference.current as Element | null)
  }, [element, refs])

  return null
}

/** Sits inside the panel. A hidden trigger cannot take focus back, so `element` does. */
export const FoldedFocusReturn = ({ element }: { element: HTMLElement | null }) => {
  const elementRef = useRef(element)
  elementRef.current = element

  useEffect(
    () => () => {
      const target = elementRef.current
      if (!target) return
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) target.focus()
      })
    },
    []
  )

  return null
}
