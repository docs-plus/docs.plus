import { useFloatingWindowsStore } from '@stores'

const discardHandlers = new Map<string, () => void>()

export function registerComposerVoiceDiscard(
  fnOrWindowId: (() => void) | string | null,
  maybeFn?: (() => void) | null
): void {
  if (typeof fnOrWindowId === 'string') {
    if (maybeFn) discardHandlers.set(fnOrWindowId, maybeFn)
    else discardHandlers.delete(fnOrWindowId)
    return
  }
  if (fnOrWindowId) discardHandlers.set('docked', fnOrWindowId)
  else discardHandlers.delete('docked')
}

/**
 * Microphone mutex: cancels any OTHER window's active recording before starting
 * capture in `windowId`, and marks `windowId` protected from LRU shading.
 */
export function claimVoiceRecordingMutex(windowId: string): void {
  for (const [id, discard] of discardHandlers) {
    if (id !== windowId) discard()
  }
  useFloatingWindowsStore.getState().setActiveVoiceWindow(windowId)
}

export function releaseVoiceRecordingMutex(windowId: string): void {
  const store = useFloatingWindowsStore.getState()
  if (store.activeVoiceWindowId === windowId) {
    store.setActiveVoiceWindow(null)
  }
}

export function discardComposerVoiceNote(windowId?: string): void {
  if (windowId) {
    discardHandlers.get(windowId)?.()
    releaseVoiceRecordingMutex(windowId)
    return
  }
  for (const discard of discardHandlers.values()) {
    discard()
  }
  useFloatingWindowsStore.getState().setActiveVoiceWindow(null)
}
