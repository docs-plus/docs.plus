import { type PadMode, useStore, type Workspace } from '@stores'
import { getCallerUserId, selectDocumentEditingLocked } from '@utils/documentAccessPolicy'

export const PAD_MODE_STORAGE_PREFIX = 'docsy:pad-mode:'

/**
 * Reads the persisted per-document desktop mode (`editing` | `viewing`).
 * Falls back cleanly to `'editing'` during SSR or when `localStorage` is unavailable.
 */
export function readPersistedPadMode(documentId?: string | null): PadMode {
  if (!documentId || typeof window === 'undefined') return 'editing'
  try {
    return window.localStorage.getItem(`${PAD_MODE_STORAGE_PREFIX}${documentId}`) === 'viewing'
      ? 'viewing'
      : 'editing'
  } catch {
    return 'editing'
  }
}

/**
 * Persists personal desktop mode per document (`'viewing'` stored, `'editing'` clears storage).
 * Silently degrades in private browsing / quota exhaustion so mode remains in memory.
 */
export function persistPadMode(documentId: string | undefined | null, mode: PadMode): void {
  if (!documentId || typeof window === 'undefined') return
  try {
    const key = `${PAD_MODE_STORAGE_PREFIX}${documentId}`
    if (mode === 'viewing') window.localStorage.setItem(key, 'viewing')
    else window.localStorage.removeItem(key)
  } catch {
    // private-mode / quota — mode stays in memory
  }
}

/**
 * Whether the desktop pad editor is allowed to be editable (Axis 1 durable lock AND
 * Axis 2 personal desktop Viewing / Read full screen modes). Mobile keeps its own EditFAB / keyboard flow.
 */
export const selectDesktopEditorEditable = (settings: Workspace, userId?: string | null): boolean =>
  !selectDocumentEditingLocked(settings, userId) &&
  (Boolean(settings.editor?.isMobile) || (settings.padMode !== 'viewing' && !settings.fullRead))

/**
 * Whether the desktop pad editor is allowed to return to editable mode (e.g. after a
 * sash drag). Single gate for Axis 1 (durable editing lock) and Axis 2 (Viewing / Read full screen).
 */
export const canDesktopEditorBeEditable = (): boolean =>
  selectDesktopEditorEditable(useStore.getState().settings, getCallerUserId())

/**
 * True only on desktop when the caller has edit permission and personally switched to Viewing mode.
 */
export const selectIsDesktopViewingMode = (settings: Workspace, userId?: string | null): boolean =>
  !settings.editor?.isMobile &&
  !selectDocumentEditingLocked(settings, userId) &&
  settings.padMode === 'viewing'
