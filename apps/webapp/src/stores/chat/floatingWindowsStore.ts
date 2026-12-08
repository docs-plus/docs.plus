import { create } from 'zustand'

import {
  type ChatWindow,
  type ChatWindowBreadcrumb,
  type ChatWindowsState,
  clampFloatingOpenToViewport,
  closeAllFloatingWindows,
  closeDockedWindow,
  closeFloatingWindow,
  collapseAllFloatingWindows,
  createEmptyChatWindowsState,
  expandFloatToFullChat,
  focusFloatingWindow,
  maxOpenFloatsForViewport,
  openDockedWindow,
  openFloatingWindow,
  popOutToFloating,
  restoreFloatingSnapshot,
  restoreParkedTray,
  setActiveVoiceWindow,
  shadeFloatingWindow,
  updateWindowChannelId
} from './chatWindowsMachine'

type FloatingWindowsStore = ChatWindowsState & {
  /** Per-document snapshot so `#history` round-trip restores open/shaded rooms for the same doc. */
  sessionsByDocumentId: Map<string, ChatWindowsState>
  openFloating: (args: {
    headingId: string
    documentId: string
    channelId?: string | null
    headingPath?: ChatWindowBreadcrumb[]
    editorWidth: number
    fetchMsgsFromId?: string
  }) => void
  shadeFloating: (id: string, shaded: boolean, editorWidth: number) => void
  focusFloating: (id: string) => void
  closeFloating: (id: string) => void
  collapseAllFloating: () => void
  closeAllFloating: () => ChatWindow[]
  restoreFloatingSnapshot: (snapshot: readonly ChatWindow[], editorWidth: number) => void
  clampOpenToViewport: (editorWidth: number) => void
  expandToFullChat: (headingId: string) => void
  restoreParkedTray: (promotedHeadingId: string | null, editorWidth: number) => boolean
  restoreParkedTraySnapshot: (snapshot: readonly ChatWindow[] | null) => void
  popOutToFloating: (args: {
    headingId: string
    documentId: string
    channelId?: string | null
    headingPath?: ChatWindowBreadcrumb[]
    editorWidth: number
  }) => void
  syncDockedOpen: (args: {
    headingId: string
    documentId: string
    channelId?: string | null
    parkExistingFloats?: boolean
  }) => void
  syncDockedClosed: () => void
  setActiveVoiceWindow: (windowId: string | null) => void
  syncWindowChannelId: (headingId: string, channelId: string | null) => void
  /** Saves current document's tray before entering `#history` or restores on return. */
  stashForHistory: (documentId: string) => void
  restoreFromHistory: (documentId: string, editorWidth: number) => void
  resetAll: (nextDocumentId?: string | null) => void
}

function extractMachine(state: FloatingWindowsStore): ChatWindowsState {
  return {
    documentId: state.documentId,
    docked: state.docked,
    floating: state.floating,
    activeWindowId: state.activeWindowId,
    parkedTray: state.parkedTray,
    activeVoiceWindowId: state.activeVoiceWindowId,
    focusSeq: state.focusSeq
  }
}

export const useFloatingWindowsStore = create<FloatingWindowsStore>((set, get) => ({
  ...createEmptyChatWindowsState(null),
  sessionsByDocumentId: new Map(),

  openFloating: (args) => {
    set((state) =>
      openFloatingWindow(extractMachine(state), {
        headingId: args.headingId,
        documentId: args.documentId,
        channelId: args.channelId,
        headingPath: args.headingPath,
        maxOpen: maxOpenFloatsForViewport(args.editorWidth),
        fetchMsgsFromId: args.fetchMsgsFromId
      })
    )
  },

  shadeFloating: (id, shaded, editorWidth) => {
    set((state) =>
      shadeFloatingWindow(extractMachine(state), id, shaded, maxOpenFloatsForViewport(editorWidth))
    )
  },

  focusFloating: (id) => {
    set((state) => focusFloatingWindow(extractMachine(state), id))
  },

  closeFloating: (id) => {
    set((state) => closeFloatingWindow(extractMachine(state), id))
  },

  collapseAllFloating: () => {
    set((state) => collapseAllFloatingWindows(extractMachine(state)))
  },

  closeAllFloating: () => {
    const { next, snapshot } = closeAllFloatingWindows(extractMachine(get()))
    set(next)
    return snapshot
  },

  restoreFloatingSnapshot: (snapshot, editorWidth) => {
    set((state) =>
      restoreFloatingSnapshot(
        extractMachine(state),
        snapshot,
        maxOpenFloatsForViewport(editorWidth)
      )
    )
  },

  clampOpenToViewport: (editorWidth) => {
    set((state) =>
      clampFloatingOpenToViewport(extractMachine(state), maxOpenFloatsForViewport(editorWidth))
    )
  },

  expandToFullChat: (headingId) => {
    set((state) => expandFloatToFullChat(extractMachine(state), headingId))
  },

  restoreParkedTray: (promotedHeadingId, editorWidth) => {
    const current = get()
    if (!current.parkedTray || current.parkedTray.length === 0) {
      set((state) => closeDockedWindow(extractMachine(state)))
      return false
    }
    set((state) =>
      restoreParkedTray(
        extractMachine(state),
        promotedHeadingId,
        maxOpenFloatsForViewport(editorWidth)
      )
    )
    return true
  },

  restoreParkedTraySnapshot: (snapshot) => {
    set({ parkedTray: snapshot && snapshot.length > 0 ? snapshot.map((w) => ({ ...w })) : null })
  },

  popOutToFloating: (args) => {
    set((state) =>
      popOutToFloating(extractMachine(state), {
        headingId: args.headingId,
        documentId: args.documentId,
        channelId: args.channelId,
        headingPath: args.headingPath,
        maxOpen: maxOpenFloatsForViewport(args.editorWidth)
      })
    )
  },

  syncDockedOpen: (args) => {
    set((state) =>
      openDockedWindow(extractMachine(state), {
        headingId: args.headingId,
        documentId: args.documentId,
        channelId: args.channelId,
        parkExistingFloats: args.parkExistingFloats
      })
    )
  },

  syncDockedClosed: () => {
    set((state) => closeDockedWindow(extractMachine(state)))
  },

  setActiveVoiceWindow: (windowId) => {
    set((state) => setActiveVoiceWindow(extractMachine(state), windowId))
  },

  syncWindowChannelId: (headingId, channelId) => {
    set((state) => updateWindowChannelId(extractMachine(state), headingId, channelId))
  },

  stashForHistory: (documentId) => {
    const current = get()
    if (!documentId || current.floating.length === 0) return
    const nextSessions = new Map(current.sessionsByDocumentId)
    nextSessions.set(documentId, extractMachine(current))
    set({
      ...createEmptyChatWindowsState(documentId),
      sessionsByDocumentId: nextSessions
    })
  },

  restoreFromHistory: (documentId, editorWidth) => {
    const current = get()
    const saved = current.sessionsByDocumentId.get(documentId)
    if (!saved) return
    const nextSessions = new Map(current.sessionsByDocumentId)
    nextSessions.delete(documentId)
    const clamped = clampFloatingOpenToViewport(saved, maxOpenFloatsForViewport(editorWidth))
    set({
      ...clamped,
      sessionsByDocumentId: nextSessions
    })
  },

  resetAll: (nextDocumentId = null) => {
    set({
      ...createEmptyChatWindowsState(nextDocumentId),
      sessionsByDocumentId: new Map()
    })
  }
}))
