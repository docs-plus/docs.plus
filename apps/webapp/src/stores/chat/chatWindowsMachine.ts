import type { ChatPaneMode } from '@types'

export const DOCKED_WINDOW_ID = 'docked'
export const HARD_MAX_SHADED = 5
export const FLOAT_CAP_WIDE_VIEWPORT = 1280
export const FLOAT_MAX_OPEN_WIDE = 2
export const FLOAT_MAX_OPEN_NARROW = 1

export type ChatWindowSurface = 'docked' | 'floating'

export type ChatJumpRequest = {
  messageId: string
  nonce: number
}

export type ChatComposerFocusRequest = {
  headingId: string
  focusOrigin: Element | null
}

export type ChatWindowBreadcrumb = {
  id: string
  text: string
  url?: string
}

export type ChatWindow = {
  id: string
  headingId: string
  /**
   * The channel row of `headingId` in this document.
   * `undefined` while resolving, `null` when the heading has no row yet, `string` when resolved.
   * Database reads and writes use this, never `headingId`.
   */
  channelId?: string | null
  documentId: string
  headingPath: ChatWindowBreadcrumb[]
  surface: ChatWindowSurface
  shaded: boolean
  lastFocusedAt: number
  fetchMsgsFromId?: string
  /** In-place same-room message jump request consumed by `ChatroomContext` without remounting. */
  jumpRequest?: ChatJumpRequest
  /** Only the composer of `headingId` takes it, and only if focus stayed on `focusOrigin`. */
  composerFocusRequest?: ChatComposerFocusRequest
}

export type ChatWindowsSnapshot = {
  documentId: string | null
  docked: ChatWindow | null
  floating: ChatWindow[]
  activeWindowId: string | null
  /** Open/shaded floats preserved while expanded to Full Chat Mode. */
  parkedTray: ChatWindow[] | null
  /** Window currently holding the microphone mutex (protected from LRU shading). */
  activeVoiceWindowId: string | null
  /** Read only on mobile. Desktop layout & sizing live in `useDesktopPadGeometry`. */
  mobilePaneMode: ChatPaneMode
  /** Monotonic focus clock for deterministic LRU without wall-clock ties. */
  focusSeq: number
  /** Monotonic jump nonce so in-place message jumps never collide. */
  jumpSeq: number
}

export type ChatWindowsState = ChatWindowsSnapshot & {
  /** Per-document snapshot so `#history` round-trip restores open/shaded rooms for the same doc. */
  sessionsByDocumentId: Map<string, ChatWindowsSnapshot>
}

export type OpenFloatingWindowInput = {
  headingId: string
  documentId: string
  channelId?: string | null
  headingPath?: ChatWindowBreadcrumb[]
  maxOpen: number
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: ChatComposerFocusRequest
}

export type OpenDockedWindowInput = {
  headingId: string
  documentId: string
  channelId?: string | null
  headingPath?: ChatWindowBreadcrumb[]
  /** When true, existing floats are snapshotted into `parkedTray` instead of dropped. */
  parkExistingFloats?: boolean
  /** Explicit parked-tray snapshot to attach atomically (e.g., undo after Full Chat close). */
  parkedTray?: readonly ChatWindow[] | null
  fetchMsgsFromId?: string
  jumpRequest?: ChatJumpRequest
  composerFocusRequest?: ChatComposerFocusRequest
}

export function maxOpenFloatsForViewport(editorWidth: number): number {
  if (!Number.isFinite(editorWidth) || editorWidth <= 0) return FLOAT_MAX_OPEN_WIDE
  return editorWidth >= FLOAT_CAP_WIDE_VIEWPORT ? FLOAT_MAX_OPEN_WIDE : FLOAT_MAX_OPEN_NARROW
}

export function createEmptyChatWindowsSnapshot(
  documentId: string | null = null
): ChatWindowsSnapshot {
  return {
    documentId,
    docked: null,
    floating: [],
    activeWindowId: null,
    parkedTray: null,
    activeVoiceWindowId: null,
    mobilePaneMode: 'closed',
    focusSeq: 0,
    jumpSeq: 0
  }
}

export function createEmptyChatWindowsState(documentId: string | null = null): ChatWindowsState {
  return {
    ...createEmptyChatWindowsSnapshot(documentId),
    sessionsByDocumentId: new Map()
  }
}

export function makeWindowId(headingId: string): string {
  return `win:${headingId}`
}

export function selectDockedWindow(state: Pick<ChatWindowsState, 'docked'>): ChatWindow | null {
  return state.docked
}

export function selectDockedHeadingId(state: Pick<ChatWindowsState, 'docked'>): string | undefined {
  return state.docked?.headingId
}

export function selectMobilePaneMode(
  state: Pick<ChatWindowsState, 'mobilePaneMode'>
): ChatPaneMode {
  return state.mobilePaneMode
}

export function selectWindowById(
  state: Pick<ChatWindowsState, 'docked' | 'floating'>,
  windowId: string
): ChatWindow | null {
  if (windowId === DOCKED_WINDOW_ID || state.docked?.id === windowId) {
    return state.docked
  }
  return state.floating.find((w) => w.id === windowId) ?? null
}

export function selectActiveWindow(
  state: Pick<ChatWindowsState, 'docked' | 'floating' | 'activeWindowId'>
): ChatWindow | null {
  if (state.docked) return state.docked
  if (!state.activeWindowId) return null
  return state.floating.find((w) => w.id === state.activeWindowId && !w.shaded) ?? null
}

export function selectActiveHeadingId(
  state: Pick<ChatWindowsState, 'docked' | 'floating' | 'activeWindowId'>
): string | null {
  return selectActiveWindow(state)?.headingId ?? null
}

/**
 * The pad can only take the keyboard while the mobile chat pane is closed — the document is
 * scroll-only at every other mode. Deliberately separate from `selectDocumentEditingLocked`,
 * which `CONTEXT.md` reserves for the durable access concept; this is transient layout state.
 */
export function selectPadOwnsKeyboard(state: Pick<ChatWindowsState, 'mobilePaneMode'>): boolean {
  return state.mobilePaneMode === 'closed'
}

function sameBreadcrumbPath(
  prev: readonly ChatWindowBreadcrumb[],
  next: readonly ChatWindowBreadcrumb[]
): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) {
    if (
      prev[i]?.id !== next[i]?.id ||
      prev[i]?.text !== next[i]?.text ||
      prev[i]?.url !== next[i]?.url
    ) {
      return false
    }
  }
  return true
}

function extractSnapshot(state: ChatWindowsState): ChatWindowsSnapshot {
  return {
    documentId: state.documentId,
    docked: state.docked ? { ...state.docked } : null,
    floating: state.floating.map((w) => ({ ...w })),
    activeWindowId: state.activeWindowId,
    parkedTray: state.parkedTray ? state.parkedTray.map((w) => ({ ...w })) : null,
    activeVoiceWindowId: state.activeVoiceWindowId,
    mobilePaneMode: state.mobilePaneMode,
    focusSeq: state.focusSeq,
    jumpSeq: state.jumpSeq
  }
}

function reconcileActiveVoice(
  activeVoiceWindowId: string | null,
  docked: ChatWindow | null,
  floating: readonly ChatWindow[]
): string | null {
  if (!activeVoiceWindowId) return null
  if (activeVoiceWindowId === DOCKED_WINDOW_ID) return docked ? activeVoiceWindowId : null
  return floating.some((w) => w.id === activeVoiceWindowId && !w.shaded)
    ? activeVoiceWindowId
    : null
}

/**
 * Simple LRU cap enforcement:
 * - Never exceeds `maxOpen` open floating cards (shades oldest open non-protected victim).
 * - Protects `activeVoiceWindowId` (strictly ahead of `protectedId`) so live recordings survive.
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

  const openList = list.filter((w) => !w.shaded)
  if (openList.length > safeMaxOpen) {
    const protectionTier = (id: string) =>
      (id === activeVoiceWindowId ? 2 : 0) + (id === protectedId ? 1 : 0)
    openList.sort(
      (a, b) => protectionTier(a.id) - protectionTier(b.id) || a.lastFocusedAt - b.lastFocusedAt
    )
    for (let i = 0; i < openList.length - safeMaxOpen; i += 1) {
      openList[i]!.shaded = true
    }
  }

  const shadedList = list.filter((w) => w.shaded)
  if (shadedList.length > HARD_MAX_SHADED) {
    shadedList.sort((a, b) => a.lastFocusedAt - b.lastFocusedAt)
    const evictedIds = new Set(
      shadedList.slice(0, shadedList.length - HARD_MAX_SHADED).map((w) => w.id)
    )
    return list.filter((w) => !evictedIds.has(w.id))
  }

  return list
}

function nextActiveFloatingId(windows: readonly ChatWindow[]): string | null {
  const open = windows.filter((w) => !w.shaded).sort((a, b) => b.lastFocusedAt - a.lastFocusedAt)
  return open[0]?.id ?? null
}

function finalizeFloating(
  state: ChatWindowsState,
  floating: readonly ChatWindow[],
  maxOpen: number,
  preferredActiveId: string | null,
  voiceId: string | null
): ChatWindowsState {
  const capped = enforceFloatingCaps(floating, maxOpen, preferredActiveId, voiceId)
  const activeWindowId =
    preferredActiveId && capped.some((w) => w.id === preferredActiveId && !w.shaded)
      ? preferredActiveId
      : nextActiveFloatingId(capped)
  return {
    ...state,
    floating: capped,
    activeWindowId,
    activeVoiceWindowId: reconcileActiveVoice(voiceId, state.docked, capped)
  }
}

function resolveWindowNavigation({
  prev,
  canJumpInPlace,
  inputFetchMsgsFromId,
  inputJumpRequest,
  jumpSeq
}: {
  prev: Pick<ChatWindow, 'fetchMsgsFromId' | 'jumpRequest'> | null
  canJumpInPlace: boolean
  inputFetchMsgsFromId: string | undefined
  inputJumpRequest: ChatJumpRequest | undefined
  jumpSeq: number
}): {
  fetchMsgsFromId: string | undefined
  jumpRequest: ChatJumpRequest | undefined
  jumpSeq: number
} {
  if (inputJumpRequest) {
    return {
      fetchMsgsFromId: prev ? prev.fetchMsgsFromId : inputFetchMsgsFromId,
      jumpRequest: inputJumpRequest,
      jumpSeq
    }
  }
  if (canJumpInPlace && inputFetchMsgsFromId) {
    const nextJumpSeq = jumpSeq + 1
    return {
      fetchMsgsFromId: prev?.fetchMsgsFromId,
      jumpRequest: { messageId: inputFetchMsgsFromId, nonce: nextJumpSeq },
      jumpSeq: nextJumpSeq
    }
  }
  return {
    fetchMsgsFromId:
      inputFetchMsgsFromId !== undefined ? inputFetchMsgsFromId : prev?.fetchMsgsFromId,
    jumpRequest: prev?.jumpRequest,
    jumpSeq
  }
}

/** Opens or promotes a floating card in exclusive mode (clears any active Dock). */
export function openFloatingWindow(
  state: ChatWindowsState,
  input: OpenFloatingWindowInput
): ChatWindowsState {
  const focusSeq = state.focusSeq + 1
  const id = makeWindowId(input.headingId)
  const existingIdx = state.floating.findIndex((w) => w.headingId === input.headingId)
  const dockedSource =
    state.docked &&
    state.docked.headingId === input.headingId &&
    state.docked.documentId === input.documentId
      ? state.docked
      : null

  const existing = existingIdx >= 0 ? state.floating[existingIdx]! : null
  const nextChannelId =
    input.channelId !== undefined
      ? input.channelId
      : dockedSource?.channelId !== undefined
        ? dockedSource.channelId
        : existing?.channelId
  const nextHeadingPath =
    input.headingPath ??
    (dockedSource && dockedSource.headingPath.length > 0
      ? dockedSource.headingPath
      : existing?.headingPath) ??
    []

  const nav = resolveWindowNavigation({
    prev: existing,
    canJumpInPlace: Boolean(existing && !existing.shaded && typeof nextChannelId === 'string'),
    inputFetchMsgsFromId: input.fetchMsgsFromId,
    inputJumpRequest: input.jumpRequest,
    jumpSeq: state.jumpSeq
  })

  const nextWindow: ChatWindow = {
    id,
    headingId: input.headingId,
    channelId: nextChannelId,
    documentId: input.documentId,
    headingPath: nextHeadingPath,
    surface: 'floating',
    shaded: false,
    lastFocusedAt: focusSeq,
    fetchMsgsFromId: nav.fetchMsgsFromId,
    jumpRequest: nav.jumpRequest,
    composerFocusRequest: input.composerFocusRequest
  }

  const nextFloating = existing
    ? state.floating.map((w, idx) => (idx === existingIdx ? nextWindow : w))
    : [...state.floating, nextWindow]

  const nextActiveVoice =
    state.activeVoiceWindowId === DOCKED_WINDOW_ID ? null : state.activeVoiceWindowId

  return finalizeFloating(
    {
      ...state,
      documentId: input.documentId,
      docked: null,
      parkedTray: null,
      mobilePaneMode: 'closed',
      focusSeq,
      jumpSeq: nav.jumpSeq
    },
    nextFloating,
    input.maxOpen,
    id,
    nextActiveVoice
  )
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
  const preferredActiveId = shaded
    ? state.activeWindowId === id
      ? null
      : state.activeWindowId
    : id
  const nextVoiceId = shaded && state.activeVoiceWindowId === id ? null : state.activeVoiceWindowId

  return finalizeFloating({ ...state, focusSeq }, updated, maxOpen, preferredActiveId, nextVoiceId)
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
  if (state.floating.every((w) => w.shaded)) return state
  const allShaded = state.floating.map((w) => (w.shaded ? w : { ...w, shaded: true }))
  const capped = enforceFloatingCaps(allShaded, FLOAT_MAX_OPEN_WIDE, null, null)
  return {
    ...state,
    floating: capped,
    activeWindowId: state.docked ? DOCKED_WINDOW_ID : null,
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
      activeWindowId: state.docked ? DOCKED_WINDOW_ID : null,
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
  return finalizeFloating(
    {
      ...state,
      docked: null,
      parkedTray: null,
      mobilePaneMode: 'closed'
    },
    restored,
    maxOpen,
    nextActiveFloatingId(restored),
    state.activeVoiceWindowId
  )
}

export function clampFloatingOpenToViewport(
  state: ChatWindowsState,
  maxOpen: number
): ChatWindowsState {
  const openCount = state.floating.filter((w) => !w.shaded).length
  if (openCount <= maxOpen) return state
  return finalizeFloating(
    state,
    state.floating,
    maxOpen,
    state.activeWindowId,
    state.activeVoiceWindowId
  )
}

/**
 * Opens or updates the single docked / Full Chat / mobile Chat pane window.
 * Exclusive mode: clears floating tray (or snapshots it into `parkedTray` when expanding to Full Chat).
 * Inherits resolved `channelId` and `headingPath` when docking an open float.
 * ADR-0002 mobile pane invariant: seeds `'expanded'` only from `'closed'`; switching headings in `'half'` stays `'half'`.
 */
export function openDockedWindow(
  state: ChatWindowsState,
  input: OpenDockedWindowInput
): ChatWindowsState {
  const focusSeq = state.focusSeq + 1
  const prev = state.docked
  const isSameHeading = prev?.headingId === input.headingId
  const floatSource = !isSameHeading
    ? (state.floating.find(
        (w) => w.headingId === input.headingId && w.documentId === input.documentId
      ) ?? null)
    : null

  const nextChannelId =
    input.channelId !== undefined
      ? input.channelId
      : isSameHeading
        ? prev.channelId
        : floatSource?.channelId

  const nextHeadingPath =
    input.headingPath !== undefined
      ? input.headingPath
      : isSameHeading
        ? prev.headingPath
        : (floatSource?.headingPath ?? [])

  const nav = resolveWindowNavigation({
    prev: isSameHeading ? prev : null,
    canJumpInPlace: isSameHeading && typeof nextChannelId === 'string',
    inputFetchMsgsFromId: input.fetchMsgsFromId,
    inputJumpRequest: input.jumpRequest,
    jumpSeq: state.jumpSeq
  })

  const docked: ChatWindow = {
    id: DOCKED_WINDOW_ID,
    headingId: input.headingId,
    channelId: nextChannelId,
    documentId: input.documentId,
    headingPath: nextHeadingPath,
    surface: 'docked',
    shaded: false,
    lastFocusedAt: focusSeq,
    fetchMsgsFromId: nav.fetchMsgsFromId,
    jumpRequest: nav.jumpRequest,
    // Every open overwrites the focus request so stale requests never fire on a later composer.
    composerFocusRequest: input.composerFocusRequest
  }

  const nextParkedTray =
    input.parkedTray !== undefined
      ? input.parkedTray && input.parkedTray.length > 0
        ? input.parkedTray.map((w) => ({ ...w }))
        : null
      : input.parkExistingFloats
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
    activeWindowId: DOCKED_WINDOW_ID,
    activeVoiceWindowId:
      state.activeVoiceWindowId === DOCKED_WINDOW_ID && isSameHeading ? DOCKED_WINDOW_ID : null,
    mobilePaneMode: state.mobilePaneMode === 'closed' ? 'expanded' : state.mobilePaneMode,
    focusSeq,
    jumpSeq: nav.jumpSeq
  }
}

/** Expands a floating window to Full Chat Mode, snapshotting all floats into `parkedTray`. */
export function expandFloatToFullChat(
  state: ChatWindowsState,
  headingId: string,
  options?: { composerFocusRequest?: ChatComposerFocusRequest }
): ChatWindowsState {
  const source = state.floating.find((w) => w.headingId === headingId)
  const docId = source?.documentId ?? state.documentId ?? ''
  return openDockedWindow(state, {
    headingId,
    documentId: docId,
    channelId: source?.channelId,
    headingPath: source?.headingPath,
    fetchMsgsFromId: source?.fetchMsgsFromId,
    composerFocusRequest: options?.composerFocusRequest,
    parkExistingFloats: true
  })
}

/** Restores `parkedTray` on `← Doc` (`Esc` L6) with the active Full Chat room promoted open. */
export function restoreParkedTray(
  state: ChatWindowsState,
  promotedHeadingId: string | null,
  maxOpen: number
): ChatWindowsState {
  if (!state.parkedTray || state.parkedTray.length === 0) {
    return closeDockedWindow(state)
  }

  const floating = state.parkedTray.map((w) => ({ ...w, surface: 'floating' as const }))
  if (!promotedHeadingId) {
    return finalizeFloating(
      { ...state, docked: null, parkedTray: null, mobilePaneMode: 'closed' },
      floating,
      maxOpen,
      null,
      null
    )
  }

  return openFloatingWindow(
    { ...state, floating, parkedTray: null },
    {
      headingId: promotedHeadingId,
      documentId: state.documentId ?? state.docked?.documentId ?? '',
      maxOpen
    }
  )
}

/**
 * Pops Full Chat / Dock down to Floating, preserving resolved `channelId` & `headingPath`
 * and restoring any `parkedTray`.
 */
export function popOutToFloating(
  state: ChatWindowsState,
  input: OpenFloatingWindowInput
): ChatWindowsState {
  const floating =
    state.parkedTray && state.parkedTray.length > 0
      ? state.parkedTray.map((w) => ({ ...w, surface: 'floating' as const }))
      : state.floating
  return openFloatingWindow({ ...state, floating, parkedTray: null }, input)
}

export function closeDockedWindow(state: ChatWindowsState): ChatWindowsState {
  if (!state.docked && !state.parkedTray && state.mobilePaneMode === 'closed') return state
  return {
    ...state,
    docked: null,
    parkedTray: null,
    mobilePaneMode: 'closed',
    activeWindowId: nextActiveFloatingId(state.floating),
    activeVoiceWindowId:
      state.activeVoiceWindowId === DOCKED_WINDOW_ID ? null : state.activeVoiceWindowId
  }
}

export function clearParkedTray(state: ChatWindowsState): ChatWindowsState {
  if (!state.parkedTray) return state
  return { ...state, parkedTray: null }
}

export function setMobilePaneMode(state: ChatWindowsState, mode: ChatPaneMode): ChatWindowsState {
  if (state.mobilePaneMode === mode) return state
  return { ...state, mobilePaneMode: mode }
}

export function setActiveVoiceWindow(
  state: ChatWindowsState,
  windowId: string | null
): ChatWindowsState {
  if (state.activeVoiceWindowId === windowId) return state
  return { ...state, activeVoiceWindowId: windowId }
}

function mapWindow(
  state: ChatWindowsState,
  windowId: string,
  updater: (win: ChatWindow) => ChatWindow | null
): ChatWindowsState {
  if (windowId === DOCKED_WINDOW_ID || state.docked?.id === windowId) {
    if (!state.docked) return state
    const next = updater(state.docked)
    if (!next || next === state.docked) return state
    return { ...state, docked: next }
  }

  const idx = state.floating.findIndex((w) => w.id === windowId)
  if (idx < 0) return state
  const prev = state.floating[idx]!
  const next = updater(prev)
  if (!next || next === prev) return state

  const nextFloating = state.floating.slice()
  nextFloating[idx] = next
  return { ...state, floating: nextFloating }
}

/**
 * Updates `channelId` (`string | null | undefined`) on a single window only if it still owns `headingId`.
 * Accepting `undefined` supports the `#402` post-join retry reset without racing other windows.
 */
export function updateWindowChannelId(
  state: ChatWindowsState,
  windowId: string,
  headingId: string,
  channelId: string | null | undefined
): ChatWindowsState {
  return mapWindow(state, windowId, (win) => {
    if (win.headingId !== headingId || win.channelId === channelId) return null
    return { ...win, channelId }
  })
}

export function updateWindowHeadingPath(
  state: ChatWindowsState,
  windowId: string,
  headingId: string,
  headingPath: ChatWindowBreadcrumb[]
): ChatWindowsState {
  return mapWindow(state, windowId, (win) => {
    if (win.headingId !== headingId || sameBreadcrumbPath(win.headingPath, headingPath)) return null
    return { ...win, headingPath }
  })
}

export function clearWindowJumpRequest(
  state: ChatWindowsState,
  windowId: string,
  nonce: number
): ChatWindowsState {
  return mapWindow(state, windowId, (win) => {
    if (win.jumpRequest?.nonce !== nonce) return null
    return { ...win, jumpRequest: undefined }
  })
}

export function consumeWindowFocusRequest(
  state: ChatWindowsState,
  windowId: string,
  headingId: string
): ChatWindowsState {
  return mapWindow(state, windowId, (win) => {
    if (!win.composerFocusRequest || win.composerFocusRequest.headingId !== headingId) return null
    return { ...win, composerFocusRequest: undefined }
  })
}

/** Stashes open/shaded floating rooms (or a Full-Chat `parkedTray`) per `documentId` before entering `#history`. */
export function stashWindowsForHistory(
  state: ChatWindowsState,
  documentId: string
): ChatWindowsState {
  if (!documentId) return state
  if (state.floating.length === 0) {
    if (!state.parkedTray || state.parkedTray.length === 0) return state
    const parkedFloats = state.parkedTray.map((w) => ({ ...w, surface: 'floating' as const }))
    const nextSessions = new Map(state.sessionsByDocumentId)
    nextSessions.set(documentId, {
      ...extractSnapshot(state),
      docked: null,
      floating: parkedFloats,
      activeWindowId: nextActiveFloatingId(parkedFloats),
      parkedTray: null,
      activeVoiceWindowId: null,
      mobilePaneMode: 'closed'
    })
    return {
      ...state,
      parkedTray: null,
      sessionsByDocumentId: nextSessions
    }
  }
  const nextSessions = new Map(state.sessionsByDocumentId)
  nextSessions.set(documentId, extractSnapshot(state))
  return {
    ...createEmptyChatWindowsSnapshot(documentId),
    focusSeq: state.focusSeq,
    jumpSeq: state.jumpSeq,
    sessionsByDocumentId: nextSessions
  }
}

export function restoreWindowsFromHistory(
  state: ChatWindowsState,
  documentId: string,
  maxOpen: number
): ChatWindowsState {
  const saved = state.sessionsByDocumentId.get(documentId)
  if (!saved) return state
  const nextSessions = new Map(state.sessionsByDocumentId)
  nextSessions.delete(documentId)
  const restored: ChatWindowsState = {
    ...saved,
    focusSeq: Math.max(state.focusSeq, saved.focusSeq),
    jumpSeq: Math.max(state.jumpSeq, saved.jumpSeq),
    sessionsByDocumentId: nextSessions
  }
  return clampFloatingOpenToViewport(restored, maxOpen)
}
