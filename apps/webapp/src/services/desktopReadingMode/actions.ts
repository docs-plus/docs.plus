import {
  clearFoldOverride,
  hasFoldOverride,
  setFoldOverride
} from '@components/TipTap/extensions/heading-fold'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { overlayRegistry } from '@services/overlayRegistry'
import { padOverlays } from '@services/padOverlays'
import { type PadMode, selectDocumentId, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import type { TocOutlineNode } from '@types'
import { isDocumentEditingLocked } from '@utils/documentAccessPolicy'

import { persistPadMode } from './editability'
import { browserFullscreen } from './fullscreen'
import type {
  EnterFullReadModeOptions,
  ExitFullReadModeOptions,
  FullReadSectionState,
  HandleFullReadFullscreenChangeOptions,
  SetDesktopPadModeOptions
} from './types'

/** Discrete text scale steps for Read full screen (`--full-read-scale`). */
export const FULL_READ_SCALES = [1.25, 1.4, 1.6] as const
export const DEFAULT_FULL_READ_SCALE_INDEX = 1

/**
 * Switches personal desktop Viewing / Editing mode (Axis 2), persists it per document,
 * and announces the change via the single app-level polite live region.
 */
export function setDesktopPadMode(mode: PadMode, options: SetDesktopPadModeOptions = {}): boolean {
  const state = useStore.getState()
  if (state.settings.editor.isMobile) return false
  if (isDocumentEditingLocked()) return false
  if (state.settings.padMode === mode) return false

  state.setWorkspaceSetting('padMode', mode)
  persistPadMode(selectDocumentId(state), mode)

  if (options.announce !== false) {
    announcePolite(mode === 'viewing' ? 'Viewing mode on. Typing is off.' : 'Editing mode on.')
  }
  return true
}

function resolveSectionIndex(
  sections: readonly TocOutlineNode[],
  focusedHeadingId: string | null
): number {
  if (!focusedHeadingId) return 0
  const matchedIndex = sections.findIndex((section) => section.id === focusedHeadingId)
  return matchedIndex >= 0 ? matchedIndex : 0
}

/**
 * Resolves the reader's current section dynamically from live TOC headings (`outlineOf(doc)`)
 * anchored on `focusedHeadingId` so remote Yjs heading inserts/deletes never mis-index the reader.
 */
export function resolveFullReadSectionState(
  sections: readonly TocOutlineNode[],
  focusedHeadingId: string | null
): FullReadSectionState {
  const count = sections.length
  if (count === 0) {
    return { index: -1, count: 0, current: null, hasPrev: false, hasNext: false }
  }
  const index = resolveSectionIndex(sections, focusedHeadingId)
  return {
    index,
    count,
    current: sections[index],
    hasPrev: index > 0,
    hasNext: index < count - 1
  }
}

/**
 * Computes the next/previous target heading anchored on `focusedHeadingId` against live
 * TOC headings (`outlineOf(doc)`). Returns `null` at the boundary or when the doc has no headings.
 */
export function resolveFullReadStepTarget(
  sections: readonly TocOutlineNode[],
  focusedHeadingId: string | null,
  delta: -1 | 1
): TocOutlineNode | null {
  const count = sections.length
  if (count === 0) return null
  const nextIndex = resolveSectionIndex(sections, focusedHeadingId) + delta
  if (nextIndex < 0 || nextIndex >= count) return null
  return sections[nextIndex]
}

/** Applies the non-persistent `'full-read'` fold override holding an empty folded set. */
export function applyFullReadFoldOverride(editor?: Editor | null): void {
  if (!editor || editor.isDestroyed || editor.view?.isDestroyed) return
  if (hasFoldOverride(editor.state, 'full-read')) return
  editor.view.dispatch(setFoldOverride(editor.state.tr, 'full-read', []))
}

/** Clears the `'full-read'` fold override without mutating persisted `baseFolded`. */
function clearFullReadFoldOverride(editor?: Editor | null): void {
  if (!editor || editor.isDestroyed || editor.view?.isDestroyed) return
  if (!hasFoldOverride(editor.state, 'full-read')) return
  editor.view.dispatch(clearFoldOverride(editor.state.tr, 'full-read'))
}

/**
 * Enters desktop Read full screen (#614):
 * - Steps Full Chat Mode down silently first so `#padPane` is no longer `inert`/`hidden`.
 * - Dismisses transient popovers/comment docks.
 * - Sets session-only `fullRead: true` (never touches `padMode` or `localStorage`).
 * - Applies the `'full-read'` `HeadingFold` override (empty set = all sections unfolded).
 * - Requests browser fullscreen via the shared fullscreen coordinator with graceful fallback.
 */
export function enterFullReadMode(options: EnterFullReadModeOptions = {}): boolean {
  const state = useStore.getState()
  if (state.settings.editor.isMobile) return false
  if (state.settings.accessRemoved) return false
  const editor = state.settings.editor.instance
  if (!editor || editor.isDestroyed) return false
  if (state.settings.fullRead) return false

  padOverlays.dismissTransient()

  if (useDesktopPadGeometry.getState().effectiveLayout === 'full') {
    headingChat.setLayout('reveal-document', { silent: true })
  }

  state.setWorkspaceSetting('fullRead', true)
  applyFullReadFoldOverride(editor)

  const fullscreen = options.fullscreen ?? browserFullscreen
  void fullscreen.acquire('full-read')

  announcePolite('Full screen reading on.')
  return true
}

/**
 * Exits desktop Read full screen (#614), restoring the user's prior `padMode` and saved folds
 * intact, and exiting browser fullscreen only if Read full screen requested it.
 */
export function exitFullReadMode(options: ExitFullReadModeOptions = {}): boolean {
  const state = useStore.getState()
  const wasFullRead = state.settings.fullRead
  const editor = state.settings.editor.instance

  if (wasFullRead) {
    state.setWorkspaceSetting('fullRead', false)
  }
  clearFullReadFoldOverride(editor)

  const fullscreen = options.fullscreen ?? browserFullscreen
  void fullscreen.release('full-read', { skipBrowserExit: options.skipFullscreenExit })

  if (!wasFullRead) return false
  if (options.announce !== false) {
    announcePolite('Exited full screen reading.')
  }
  return true
}

/**
 * Syncs browser fullscreen exit back into `fullRead` state.
 * When a modal (such as `PresentQrCodeDialog`) is open, browser `Esc` closes the modal first
 * and keeps Read full screen active; a second `Esc` then exits Read full screen.
 * Returns `true` if `fullRead` was exited.
 */
export function handleFullReadFullscreenChange(
  options: HandleFullReadFullscreenChangeOptions = {}
): boolean {
  const fullscreen = options.fullscreen ?? browserFullscreen
  if (fullscreen.isActive()) return false
  if (!fullscreen.owns('full-read')) return false

  void fullscreen.release('full-read', { skipBrowserExit: true })

  if (!useStore.getState().settings.fullRead) return false
  if (overlayRegistry.hasActiveModal(options.doc)) return false

  return exitFullReadMode({ skipFullscreenExit: true, fullscreen })
}
