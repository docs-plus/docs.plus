import type { ChatPaneMode } from '@types'
import { create } from 'zustand'

import {
  type ChatComposerFocusRequest,
  type ChatWindow,
  type ChatWindowBreadcrumb,
  type ChatWindowsState,
  clampFloatingOpenToViewport,
  clearParkedTray,
  clearWindowJumpRequest,
  closeAllFloatingWindows,
  closeDockedWindow,
  closeFloatingWindow,
  collapseAllFloatingWindows,
  consumeWindowFocusRequest,
  createEmptyChatWindowsState,
  expandFloatToFullChat,
  focusFloatingWindow,
  maxOpenFloatsForViewport,
  openDockedWindow,
  type OpenDockedWindowInput,
  openFloatingWindow,
  type OpenFloatingWindowInput,
  popOutToFloating,
  restoreFloatingSnapshot,
  restoreParkedTray,
  restoreWindowsFromHistory,
  setActiveVoiceWindow,
  setMobilePaneMode,
  shadeFloatingWindow,
  stashWindowsForHistory,
  updateWindowChannelId,
  updateWindowHeadingPath
} from './chatWindowsMachine'

type ChatWindowsStore = ChatWindowsState & {
  openDocked: (input: OpenDockedWindowInput) => void
  closeDocked: () => void
  setMobilePaneMode: (mode: ChatPaneMode) => void
  openFloating: (args: Omit<OpenFloatingWindowInput, 'maxOpen'> & { editorWidth: number }) => void
  shadeFloating: (id: string, shaded: boolean, editorWidth: number) => void
  focusFloating: (id: string) => void
  closeFloating: (id: string) => void
  collapseAllFloating: () => void
  closeAllFloating: () => ChatWindow[]
  restoreFloatingSnapshot: (snapshot: readonly ChatWindow[], editorWidth: number) => void
  clampOpenToViewport: (editorWidth: number) => void
  expandToFullChat: (
    headingId: string,
    options?: { composerFocusRequest?: ChatComposerFocusRequest }
  ) => void
  restoreParkedTray: (promotedHeadingId: string | null, editorWidth: number) => boolean
  clearParkedTray: () => void
  popOutToFloating: (
    args: Omit<OpenFloatingWindowInput, 'maxOpen'> & { editorWidth: number }
  ) => void
  setActiveVoiceWindow: (windowId: string | null) => void
  setWindowChannelId: (
    windowId: string,
    headingId: string,
    channelId: string | null | undefined
  ) => void
  setWindowHeadingPath: (
    windowId: string,
    headingId: string,
    headingPath: ChatWindowBreadcrumb[]
  ) => void
  clearWindowJumpRequest: (windowId: string, nonce: number) => void
  consumeWindowFocusRequest: (windowId: string, headingId: string) => void
  stashForHistory: (documentId: string) => void
  restoreFromHistory: (documentId: string, editorWidth: number) => void
  resetAll: (nextDocumentId?: string | null) => void
}

/**
 * Sole authoritative store for all open Heading chat windows (Docked, Full Chat, Mobile Chat pane,
 * and Floating chat tray). Uses plain Zustand `set()` (no Immer) so DOM `focusOrigin` references
 * in `composerFocusRequest` and `sessionsByDocumentId` are never proxied.
 */
export const useChatWindowsStore = create<ChatWindowsStore>((set, get) => {
  const apply = (fn: (s: ChatWindowsState) => ChatWindowsState) =>
    set((s) => {
      const next = fn(s)
      return next === s ? s : next
    })

  return {
    ...createEmptyChatWindowsState(null),

    openDocked: (input) => apply((s) => openDockedWindow(s, input)),

    closeDocked: () => apply(closeDockedWindow),

    setMobilePaneMode: (mode) => apply((s) => setMobilePaneMode(s, mode)),

    openFloating: ({ editorWidth, ...input }) =>
      apply((s) =>
        openFloatingWindow(s, {
          ...input,
          maxOpen: maxOpenFloatsForViewport(editorWidth)
        })
      ),

    shadeFloating: (id, shaded, editorWidth) =>
      apply((s) => shadeFloatingWindow(s, id, shaded, maxOpenFloatsForViewport(editorWidth))),

    focusFloating: (id) => apply((s) => focusFloatingWindow(s, id)),

    closeFloating: (id) => apply((s) => closeFloatingWindow(s, id)),

    collapseAllFloating: () => apply(collapseAllFloatingWindows),

    closeAllFloating: () => {
      const { next, snapshot } = closeAllFloatingWindows(get())
      if (snapshot.length > 0) set(next)
      return snapshot
    },

    restoreFloatingSnapshot: (snapshot, editorWidth) =>
      apply((s) => restoreFloatingSnapshot(s, snapshot, maxOpenFloatsForViewport(editorWidth))),

    clampOpenToViewport: (editorWidth) =>
      apply((s) => clampFloatingOpenToViewport(s, maxOpenFloatsForViewport(editorWidth))),

    expandToFullChat: (headingId, options) =>
      apply((s) => expandFloatToFullChat(s, headingId, options)),

    restoreParkedTray: (promotedHeadingId, editorWidth) => {
      const hadParked = (get().parkedTray?.length ?? 0) > 0
      apply((s) => restoreParkedTray(s, promotedHeadingId, maxOpenFloatsForViewport(editorWidth)))
      return hadParked
    },

    clearParkedTray: () => apply(clearParkedTray),

    popOutToFloating: ({ editorWidth, ...input }) =>
      apply((s) =>
        popOutToFloating(s, {
          ...input,
          maxOpen: maxOpenFloatsForViewport(editorWidth)
        })
      ),

    setActiveVoiceWindow: (windowId) => apply((s) => setActiveVoiceWindow(s, windowId)),

    setWindowChannelId: (windowId, headingId, channelId) =>
      apply((s) => updateWindowChannelId(s, windowId, headingId, channelId)),

    setWindowHeadingPath: (windowId, headingId, headingPath) =>
      apply((s) => updateWindowHeadingPath(s, windowId, headingId, headingPath)),

    clearWindowJumpRequest: (windowId, nonce) =>
      apply((s) => clearWindowJumpRequest(s, windowId, nonce)),

    consumeWindowFocusRequest: (windowId, headingId) =>
      apply((s) => consumeWindowFocusRequest(s, windowId, headingId)),

    stashForHistory: (documentId) => apply((s) => stashWindowsForHistory(s, documentId)),

    restoreFromHistory: (documentId, editorWidth) =>
      apply((s) => restoreWindowsFromHistory(s, documentId, maxOpenFloatsForViewport(editorWidth))),

    resetAll: (nextDocumentId = null) => {
      set(createEmptyChatWindowsState(nextDocumentId))
    }
  }
})
