import * as toast from '@components/toast'
import { isModShortcut } from '@utils/shortcuts'
import { type RefObject, useEffect, useRef } from 'react'

import type { ViewingModeEditGuardOptions } from './types'

const VIEWING_HINT_THROTTLE_MS = 4000
const INTERACTIVE_TARGET_SELECTOR = 'input, textarea, select, button, a, [contenteditable="true"]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_TARGET_SELECTOR) !== null
}

/**
 * Emits a throttled quiet info toast when the user tries to type, paste, or drop into the
 * pad while personal Viewing mode is active. Mounted only while enabled so Editing stays hot.
 */
export function useViewingModeEditGuard(
  wrapperRef: RefObject<HTMLElement | null>,
  { enabled }: ViewingModeEditGuardOptions
): void {
  const lastViewingHintAtRef = useRef(0)

  useEffect(() => {
    const wrapper = wrapperRef.current
    if (!wrapper || !enabled) return

    const notifyViewing = () => {
      const now = Date.now()
      if (now - lastViewingHintAtRef.current < VIEWING_HINT_THROTTLE_MS) return
      lastViewingHintAtRef.current = now
      toast.Info('Viewing mode is on. Switch to Editing to make changes.', {
        id: 'viewing-mode-hint',
        duration: 3500
      })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (isInteractiveTarget(event.target)) return
      if (event.key === ' ') return

      const isEditKey =
        (!event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          (event.key.length === 1 ||
            event.key === 'Backspace' ||
            event.key === 'Delete' ||
            event.key === 'Enter')) ||
        isModShortcut(event, 'v') ||
        isModShortcut(event, 'x')

      if (!isEditKey) return
      notifyViewing()
    }

    const onPaste = (event: ClipboardEvent) => {
      if (isInteractiveTarget(event.target)) return
      notifyViewing()
    }

    const onDragOver = (event: DragEvent) => {
      if (isInteractiveTarget(event.target)) return
      const dt = event.dataTransfer
      if (!dt || (dt.files.length === 0 && dt.types.length === 0)) return
      event.preventDefault()
    }

    const onDrop = (event: DragEvent) => {
      if (isInteractiveTarget(event.target)) return
      const dt = event.dataTransfer
      if (!dt || (dt.files.length === 0 && dt.types.length === 0)) return
      event.preventDefault()
      notifyViewing()
    }

    wrapper.addEventListener('keydown', onKeyDown)
    wrapper.addEventListener('paste', onPaste)
    wrapper.addEventListener('dragover', onDragOver)
    wrapper.addEventListener('drop', onDrop)
    return () => {
      wrapper.removeEventListener('keydown', onKeyDown)
      wrapper.removeEventListener('paste', onPaste)
      wrapper.removeEventListener('dragover', onDragOver)
      wrapper.removeEventListener('drop', onDrop)
    }
  }, [wrapperRef, enabled])
}
