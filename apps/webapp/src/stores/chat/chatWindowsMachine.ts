import type { ChatJumpRequest } from './chatroom'

export const HARD_MAX_SHADED = 5
export const FLOAT_CAP_WIDE_VIEWPORT = 1280
export const FLOAT_MAX_OPEN_WIDE = 2
export const FLOAT_MAX_OPEN_NARROW = 1

export type ChatWindowSurface = 'docked' | 'floating'

export type ChatWindowBreadcrumb = {
  id: string
  text: string
  url?: string
}

export type ChatWindow = {
  id: string
  headingId: string
  channelId?: string | null
  documentId: string
  headingPath: ChatWindowBreadcrumb[]
  surface: ChatWindowSurface
  shaded: boolean
  lastFocusedAt: number
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: { headingId: string; focusOrigin: Element | null }
}

export type ChatWindowsState = {
  documentId: string | null
  docked: ChatWindow | null
  floating: ChatWindow[]
  activeWindowId: string | null
  /** Open/shaded floats preserved while expanded to Full Chat Mode. */
  parkedTray: ChatWindow[] | null
  /** Window currently holding the microphone mutex (protected from LRU shading). */
  activeVoiceWindowId: string | null
  /** Monotonic focus clock for deterministic LRU without wall-clock ties. */
  focusSeq: number
}

export type OpenFloatingWindowInput = {
  headingId: string
  documentId: string
  channelId?: string | null
  headingPath?: ChatWindowBreadcrumb[]
  maxOpen: number
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: { headingId: string; focusOrigin: Element | null }
}

export type OpenDockedWindowInput = {
  headingId: string
  documentId: string
  channelId?: string | null
  headingPath?: ChatWindowBreadcrumb[]
  /** When true, existing floats are snapshotted into `parkedTray` instead of dropped. */
  parkExistingFloats?: boolean
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: { headingId: string; focusOrigin: Element | null }
}

export function maxOpenFloatsForViewport(editorWidth: number): number {
  if (!Number.isFinite(editorWidth) || editorWidth <= 0) return FLOAT_MAX_OPEN_WIDE
  return editorWidth >= FLOAT_CAP_WIDE_VIEWPORT ? FLOAT_MAX_OPEN_WIDE : FLOAT_MAX_OPEN_NARROW
}

export function createEmptyChatWindowsState(documentId: string | null = null): ChatWindowsState {
  return {
    documentId,
    docked: null,
    floating: [],
    activeWindowId: null,
    parkedTray: null,
    activeVoiceWindowId: null,
    focusSeq: 0
  }
}

export function makeWindowId(headingId: string): string {
  return `win:${headingId}`
}

/**
 * Simple LRU cap enforcement:
 * - Never exceeds `maxOpen` open floating cards (shades oldest open non-protected victim).
 * - Protects `activeVoiceWindowId` and `protectedId` (typically the newly opened/focused window).
 * - Never exceeds `HARD_MAX_SHADED` shaded cards (evicts oldest shaded entry; drafts stay in IDB).
 */
function enforceFloatingCaps(
  windows: readonly ChatWindow[],
  maxOpen: number,
  protectedId: string | null,
  activeVoiceWindowId: string | null
): ChatWindow[] {
  const safeMaxOpen = Math.max(1, Math.min(FLOAT_MAX_OPEN_WIDE, Math.floor(maxOpen)))
  const list = windows.map((w) => ({ ...w }))

  // 1. Shade excess open windows (oldest lastFocusedAt first; protect voice & current).
  let openList = list.filter((w) => !w.shaded)
  while (openList.length > safeMaxOpen) {
    const candidates = openList
      .filter((w) => w.id !== protectedId && w.id !== activeVoiceWindowId)
      .sort((a, b) => a.lastFocusedAt - b.lastFocusedAt)
    const fallback = openList
      .filter((w) => w.id !== protectedId)
      .sort((a, b) => a.lastFocusedAt - b.lastFocusedAt)
    const victim = candidates[0] ?? fallback[0] ?? openList[0]
    if (!victim) break
    victim.shaded = true
    openList = list.filter((w) => !w.shaded)
  }

  // 2. Evict oldest shaded entries beyond HARD_MAX_SHADED.
  let shadedList = list.filter((w) => w.shaded)
  while (shadedList.length > HARD_MAX_SHADED) {
    const oldest = [...shadedList].sort((a, b) => a.lastFocusedAt - b.lastFocusedAt)[0]
    if (!oldest) break
    const idx = list.findIndex((w) => w.id === oldest.id)
    if (idx < 0) break
    list.splice(idx, 1)
    shadedList = list.filter((w) => w.shaded)
  }

  return list
}

function nextActiveFloatingId(windows: readonly ChatWindow[]): string | null {
  const open = windows.filter((w) => !w.shaded).sort((a, b) => b.lastFocusedAt - a.lastFocusedAt)
  return open[0]?.id ?? null
}

/** Opens or promotes a floating card in exclusive mode (clears any active Dock). */
export function openFloatingWindow(
  state: ChatWindowsState,
  input: OpenFloatingWindowInput
): ChatWindowsState {
  const focusSeq = state.focusSeq + 1
  const id = makeWindowId(input.headingId)
  const existingIdx = state.floating.findIndex((w) => w.headingId === input.headingId)

  let nextFloating: ChatWindow[]
  if (existingIdx >= 0) {
    nextFloating = state.floating.map((w, idx) =>
      idx === existingIdx
        ? {
            ...w,
            shaded: false,
            surface: 'floating',
            lastFocusedAt: focusSeq,
            channelId: input.channelId !== undefined ? input.channelId : w.channelId,
            headingPath: input.headingPath ?? w.headingPath,
            fetchMsgsFromId: input.fetchMsgsFromId ?? w.fetchMsgsFromId,
            jumpRequest: input.jumpRequest ?? w.jumpRequest,
            composerFocusRequest: input.composerFocusRequest ?? w.composerFocusRequest
          }
        : w
    )
  } else {
    const created: ChatWindow = {
      id,
      headingId: input.headingId,
      channelId: input.channelId,
      documentId: input.documentId,
      headingPath: input.headingPath ?? [],
      surface: 'floating',
      shaded: false,
      lastFocusedAt: focusSeq,
      fetchMsgsFromId: input.fetchMsgsFromId,
      jumpRequest: input.jumpRequest,
      composerFocusRequest: input.composerFocusRequest
    }
    nextFloating = [...state.floating, created]
  }

  const capped = enforceFloatingCaps(nextFloating, input.maxOpen, id, state.activeVoiceWindowId)

  return {
    ...state,
    documentId: input.documentId,
    // Exclusive mode (I-1 / R8): opening a floating card closes any active Dock.
    docked: null,
    parkedTray: null,
    floating: capped,
    activeWindowId: id,
    focusSeq
  }
}

export function shadeFloatingWindow(
  state: ChatWindowsState,
  id: string,
  shaded: boolean,
  maxOpen: number
): ChatWindowsState {
  const target = state.floating.find((w) => w.id === id)
  if (!target || target.shaded === shaded) return state

  const focusSeq = shaded ? state.focusSeq : state.focusSeq + 1
  const updated = state.floating.map((w) =>
    w.id === id ? { ...w, shaded, lastFocusedAt: shaded ? w.lastFocusedAt : focusSeq } : w
  )
  const capped = enforceFloatingCaps(
    updated,
    maxOpen,
    shaded ? null : id,
    state.activeVoiceWindowId
  )

  return {
    ...state,
    floating: capped,
    activeWindowId: shaded
      ? state.activeWindowId === id
        ? nextActiveFloatingId(capped)
        : state.activeWindowId
      : id,
    activeVoiceWindowId:
      shaded && state.activeVoiceWindowId === id ? null : state.activeVoiceWindowId,
    focusSeq
  }
}

export function focusFloatingWindow(state: ChatWindowsState, id: string): ChatWindowsState {
  const target = state.floating.find((w) => w.id === id && !w.shaded)
  if (!target) return state
  if (state.activeWindowId === id) return state

  const focusSeq = state.focusSeq + 1
  return {
    ...state,
    floating: state.floating.map((w) => (w.id === id ? { ...w, lastFocusedAt: focusSeq } : w)),
    activeWindowId: id,
    focusSeq
  }
}

export function closeFloatingWindow(state: ChatWindowsState, id: string): ChatWindowsState {
  const nextFloating = state.floating.filter((w) => w.id !== id)
  if (nextFloating.length === state.floating.length) return state
  return {
    ...state,
    floating: nextFloating,
    activeWindowId:
      state.activeWindowId === id ? nextActiveFloatingId(nextFloating) : state.activeWindowId,
    activeVoiceWindowId: state.activeVoiceWindowId === id ? null : state.activeVoiceWindowId
  }
}

export function collapseAllFloatingWindows(state: ChatWindowsState): ChatWindowsState {
  if (state.floating.length === 0) return state
  const allShaded = state.floating.map((w) => ({ ...w, shaded: true }))
  const capped = enforceFloatingCaps(allShaded, FLOAT_MAX_OPEN_WIDE, null, null)
  return {
    ...state,
    floating: capped,
    activeWindowId: null,
    activeVoiceWindowId: null
  }
}

export function closeAllFloatingWindows(state: ChatWindowsState): {
  next: ChatWindowsState
  snapshot: ChatWindow[]
} {
  const snapshot = state.floating.map((w) => ({ ...w }))
  return {
    snapshot,
    next: {
      ...state,
      floating: [],
      activeWindowId: state.docked ? state.docked.id : null,
      activeVoiceWindowId: null
    }
  }
}

export function restoreFloatingSnapshot(
  state: ChatWindowsState,
  snapshot: readonly ChatWindow[],
  maxOpen: number
): ChatWindowsState {
  if (snapshot.length === 0) return state
  const restored = snapshot.map((w) => ({ ...w, surface: 'floating' as const }))
  const activeId = nextActiveFloatingId(restored)
  const capped = enforceFloatingCaps(restored, maxOpen, activeId, state.activeVoiceWindowId)
  return {
    ...state,
    docked: null,
    parkedTray: null,
    floating: capped,
    activeWindowId: nextActiveFloatingId(capped)
  }
}

export function clampFloatingOpenToViewport(
  state: ChatWindowsState,
  maxOpen: number
): ChatWindowsState {
  const openCount = state.floating.filter((w) => !w.shaded).length
  if (openCount <= maxOpen) return state
  const capped = enforceFloatingCaps(
    state.floating,
    maxOpen,
    state.activeWindowId,
    state.activeVoiceWindowId
  )
  return {
    ...state,
    floating: capped,
    activeWindowId: capped.some((w) => w.id === state.activeWindowId && !w.shaded)
      ? state.activeWindowId
      : nextActiveFloatingId(capped)
  }
}

/**
 * Opens or updates the single docked/Full Chat window.
 * Exclusive mode: clears floating tray (or snapshots it into `parkedTray` when expanding to Full Chat).
 */
export function openDockedWindow(
  state: ChatWindowsState,
  input: OpenDockedWindowInput
): ChatWindowsState {
  const focusSeq = state.focusSeq + 1
  const id = makeWindowId(input.headingId)
  const docked: ChatWindow = {
    id,
    headingId: input.headingId,
    channelId: input.channelId,
    documentId: input.documentId,
    headingPath: input.headingPath ?? [],
    surface: 'docked',
    shaded: false,
    lastFocusedAt: focusSeq,
    fetchMsgsFromId: input.fetchMsgsFromId,
    jumpRequest: input.jumpRequest,
    composerFocusRequest: input.composerFocusRequest
  }

  const nextParkedTray = input.parkExistingFloats
    ? state.floating.length > 0
      ? state.floating.map((w) => ({ ...w }))
      : state.parkedTray
    : null

  return {
    ...state,
    documentId: input.documentId,
    docked,
    floating: [],
    parkedTray: nextParkedTray,
    activeWindowId: id,
    activeVoiceWindowId: null,
    focusSeq
  }
}

/** Expands a floating window to Full Chat Mode, snapshotting all floats into `parkedTray`. */
export function expandFloatToFullChat(
  state: ChatWindowsState,
  headingId: string
): ChatWindowsState {
  const source = state.floating.find((w) => w.headingId === headingId)
  const docId = source?.documentId ?? state.documentId ?? ''
  return openDockedWindow(state, {
    headingId,
    documentId: docId,
    channelId: source?.channelId,
    headingPath: source?.headingPath,
    parkExistingFloats: true
  })
}

/** Restores `parkedTray` on `← Doc` (`Esc` L8) with the active Full Chat room promoted open. */
export function restoreParkedTray(
  state: ChatWindowsState,
  promotedHeadingId: string | null,
  maxOpen: number
): ChatWindowsState {
  if (!state.parkedTray || state.parkedTray.length === 0) {
    return { ...state, docked: null, parkedTray: null, activeWindowId: null }
  }

  const base: ChatWindowsState = {
    ...state,
    docked: null,
    floating: state.parkedTray.map((w) => ({ ...w, surface: 'floating' })),
    parkedTray: null
  }

  if (!promotedHeadingId) {
    const capped = enforceFloatingCaps(base.floating, maxOpen, null, null)
    return {
      ...base,
      floating: capped,
      activeWindowId: nextActiveFloatingId(capped)
    }
  }

  return openFloatingWindow(base, {
    headingId: promotedHeadingId,
    documentId: state.documentId ?? state.docked?.documentId ?? '',
    channelId: state.docked?.headingId === promotedHeadingId ? state.docked.channelId : undefined,
    headingPath:
      state.docked?.headingId === promotedHeadingId ? state.docked.headingPath : undefined,
    maxOpen
  })
}

/** Pops Full Chat / Dock down to Floating, restoring any `parkedTray` with `headingId` promoted. */
export function popOutToFloating(
  state: ChatWindowsState,
  input: OpenFloatingWindowInput
): ChatWindowsState {
  const seedFloating =
    state.parkedTray && state.parkedTray.length > 0
      ? state.parkedTray.map((w) => ({ ...w, surface: 'floating' as const }))
      : state.floating

  return openFloatingWindow(
    {
      ...state,
      docked: null,
      parkedTray: null,
      floating: seedFloating
    },
    input
  )
}

export function closeDockedWindow(state: ChatWindowsState): ChatWindowsState {
  if (!state.docked && !state.parkedTray) return state
  return {
    ...state,
    docked: null,
    parkedTray: null,
    activeWindowId: nextActiveFloatingId(state.floating)
  }
}

export function setActiveVoiceWindow(
  state: ChatWindowsState,
  windowId: string | null
): ChatWindowsState {
  if (state.activeVoiceWindowId === windowId) return state
  return { ...state, activeVoiceWindowId: windowId }
}

export function updateWindowChannelId(
  state: ChatWindowsState,
  headingId: string,
  channelId: string | null
): ChatWindowsState {
  let changed = false
  const nextDocked =
    state.docked && state.docked.headingId === headingId && state.docked.channelId !== channelId
      ? ((changed = true), { ...state.docked, channelId })
      : state.docked
  const nextFloating = state.floating.map((w) => {
    if (w.headingId !== headingId || w.channelId === channelId) return w
    changed = true
    return { ...w, channelId }
  })
  return changed ? { ...state, docked: nextDocked, floating: nextFloating } : state
}
