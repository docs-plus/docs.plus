import { DOCKED_WINDOW_ID, useChatWindowsStore } from '@stores'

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
  if (fnOrWindowId) discardHandlers.set(DOCKED_WINDOW_ID, fnOrWindowId)
  else discardHandlers.delete(DOCKED_WINDOW_ID)
}

/**
 * Microphone mutex: cancels any OTHER window's active recording before starting
 * capture in `windowId`, and marks `windowId` protected from LRU shading.
 */
export function claimVoiceRecordingMutex(windowId: string): void {
  for (const [id, discard] of discardHandlers) {
    if (id !== windowId) discard()
  }
  useChatWindowsStore.getState().setActiveVoiceWindow(windowId)
}

export function releaseVoiceRecordingMutex(windowId: string): void {
  const store = useChatWindowsStore.getState()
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
  useChatWindowsStore.getState().setActiveVoiceWindow(null)
}
