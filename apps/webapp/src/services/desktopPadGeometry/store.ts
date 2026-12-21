import type { DesktopChatDockSide, DesktopChatLayout } from '@types'
import {
  type ChannelDetailsTab,
  CHAT_DEFAULT_HEIGHT,
  CHAT_DEFAULT_WIDTH,
  createTransitionGate,
  DESKTOP_LAYOUT_TRANSITION_GATE_MS,
  type DesktopTocMode,
  type FullChatInspectorMode,
  INSPECTOR_AUTO_OPEN_MIN_VIEWPORT,
  persistDesktopChatDock,
  resolveDesktopPadGeometry,
  RIGHT_DOCK_WIDE_TOC_MIN_VIEWPORT,
  TOC_DEFAULT_WIDTH
} from '@utils/resolveDesktopPadGeometry'
import type { RefObject } from 'react'
import { create } from 'zustand'
import { shallow } from 'zustand/vanilla/shallow'

export type EffectiveDesktopChatLayout = 'closed' | 'bottom' | 'right' | 'full'
export type ActiveDesktopDrag = 'none' | 'toc' | 'chat-bottom' | 'chat-right'

export interface DesktopPadGeometryState {
  // Synchronously derived on every state write (zero DesktopEditor useLayoutEffect sync):
  effectiveLayout: EffectiveDesktopChatLayout
  preferredDock: DesktopChatDockSide
  /** Requested session layout when open ('bottom' | 'right' | 'full'). */
  desktopLayout: DesktopChatLayout
  canDockRight: boolean
  isTightBand: boolean
  tocMode: DesktopTocMode
  tocLastWideWidth: number
  tocPinnedWideInTightBand: boolean
  effectiveTocIsRail: boolean
  autoCollapsedTocToRail: boolean
  effectiveTocWidth: number
  editorWidth: number
  effectiveChatWidth: number
  effectiveFeedWidth: number
  inspectorOpen: boolean
  inspectorMode: FullChatInspectorMode
  effectiveInspectorWidth: number
  inspectorTab: ChannelDetailsTab
  /** Derived `min(chatStoredHeight, chatMaxHeight)` — shrinking window never clobbers stored height. */
  effectiveChatHeight: number
  tocMaxWidth: number
  chatMaxWidth: number
  chatMaxHeight: number
  /** Flips ONLY on drag/settle start & end (never 60Hz). Replaces `chat-panel-resize-tick/end` for Tick rail. */
  activeDrag: ActiveDesktopDrag
  isSettlingChat: boolean
  /** Non-reactive O(1) read for Virtuoso (`ChatList`, `ChatroomContext`). Token-balanced `Set<symbol>` + 150ms tail. */
  isTransitioning(): boolean
}

export interface DesktopPadShellRefs {
  editorRowRef: RefObject<HTMLDivElement | null>
  tocRef: RefObject<HTMLDivElement | null>
  padPaneRef: RefObject<HTMLDivElement | null>
  toolbarsRef: RefObject<HTMLDivElement | null>
}

export interface ResizeHandleSashProps {
  orientation: 'horizontal' | 'vertical'
  edge?: 'left' | 'right'
  invertArrows?: boolean
  valueNow: number
  valueMin: number
  valueMax: number
  isResizing: boolean
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void
  onValueChange: (nextSize: number) => void
}

export interface RawGeometryInputs {
  editorWidth: number
  viewportHeight: number
  chatOpen: boolean
  preferredDock: DesktopChatDockSide
  desktopLayout: DesktopChatLayout
  tocMode: DesktopTocMode
  tocLastWideWidth: number
  tocPinnedWideInTightBand: boolean
  chatStoredWidth: number
  chatStoredHeight: number
  activeDrag: ActiveDesktopDrag
  isSettlingChat: boolean
  /** `null` until first Full Chat entry measures `.editor` or user explicitly toggles. */
  inspectorOpen: boolean | null
  inspectorTab: ChannelDetailsTab
}

export const transitionGate = createTransitionGate(DESKTOP_LAYOUT_TRANSITION_GATE_MS)

let raw: RawGeometryInputs = {
  editorWidth: 0,
  viewportHeight: 0,
  chatOpen: false,
  preferredDock: 'bottom',
  desktopLayout: 'bottom',
  tocMode: 'wide',
  tocLastWideWidth: TOC_DEFAULT_WIDTH,
  tocPinnedWideInTightBand: false,
  chatStoredWidth: CHAT_DEFAULT_WIDTH,
  chatStoredHeight: CHAT_DEFAULT_HEIGHT,
  activeDrag: 'none',
  isSettlingChat: false,
  inspectorOpen: null,
  inspectorTab: 'section'
}

let activeEditorRowEl: HTMLDivElement | null = null
let tocCssLocked = false
let chatCssLocked = false

export const getRawGeometry = (): Readonly<RawGeometryInputs> => raw
export const getActiveEditorRowEl = (): HTMLDivElement | null => activeEditorRowEl
export const setActiveEditorRowEl = (el: HTMLDivElement | null): void => {
  activeEditorRowEl = el
}
export const setTocCssLocked = (locked: boolean): void => {
  tocCssLocked = locked
}
export const setChatCssLocked = (locked: boolean): void => {
  chatCssLocked = locked
}
export const isChatActiveDrag = (drag: ActiveDesktopDrag): boolean =>
  drag === 'chat-bottom' || drag === 'chat-right'

export function deriveState(inputs: RawGeometryInputs): DesktopPadGeometryState {
  const effectiveInspectorOpen =
    inputs.inspectorOpen ??
    (inputs.editorWidth > 0 && inputs.editorWidth >= INSPECTOR_AUTO_OPEN_MIN_VIEWPORT)

  const solved = resolveDesktopPadGeometry({
    editorWidth: inputs.editorWidth,
    viewportHeight: inputs.viewportHeight,
    tocMode: inputs.tocMode,
    tocLastWideWidth: inputs.tocLastWideWidth,
    chatOpen: inputs.chatOpen,
    desktopLayout: inputs.desktopLayout,
    preferredDock: inputs.preferredDock,
    chatStoredWidth: inputs.chatStoredWidth,
    chatStoredHeight: inputs.chatStoredHeight,
    tocPinnedWideInTightBand: inputs.tocPinnedWideInTightBand,
    inspectorOpen: effectiveInspectorOpen
  })

  const effectiveLayout: EffectiveDesktopChatLayout = inputs.chatOpen
    ? solved.effectiveChatLayout
    : 'closed'

  return {
    effectiveLayout,
    preferredDock: inputs.preferredDock,
    desktopLayout: inputs.desktopLayout,
    canDockRight: solved.canDockRight,
    isTightBand: solved.isTightBand,
    tocMode: inputs.tocMode,
    tocLastWideWidth: inputs.tocLastWideWidth,
    tocPinnedWideInTightBand: inputs.tocPinnedWideInTightBand,
    effectiveTocIsRail: solved.effectiveTocIsRail,
    autoCollapsedTocToRail: solved.autoCollapsedTocToRail,
    effectiveTocWidth: solved.effectiveTocWidth,
    editorWidth: inputs.editorWidth,
    effectiveChatWidth: solved.effectiveChatWidth,
    effectiveFeedWidth: solved.effectiveFeedWidth,
    inspectorOpen: effectiveLayout === 'full' && solved.inspectorMode !== 'closed',
    inspectorMode: effectiveLayout === 'full' ? solved.inspectorMode : 'closed',
    effectiveInspectorWidth: effectiveLayout === 'full' ? solved.effectiveInspectorWidth : 0,
    inspectorTab: inputs.inspectorTab,
    effectiveChatHeight: solved.effectiveChatHeight,
    tocMaxWidth: solved.tocMaxWidth,
    chatMaxWidth: solved.chatMaxWidth,
    chatMaxHeight: solved.chatMaxHeight,
    activeDrag: inputs.activeDrag,
    isSettlingChat: inputs.isSettlingChat,
    isTransitioning: transitionGate.isTransitioning
  }
}

export const useDesktopPadGeometry = create<DesktopPadGeometryState>()(() => deriveState(raw))

export function writeCssVar(el: HTMLElement | null, name: string, valuePx: number): void {
  if (!el) return
  el.style.setProperty(name, `${Math.round(valuePx)}px`)
}

export function syncCssVars(state: DesktopPadGeometryState): void {
  const el = activeEditorRowEl
  if (!el) return
  if (!tocCssLocked) {
    writeCssVar(el, '--toc-width', state.effectiveTocWidth)
  }
  if (!chatCssLocked) {
    writeCssVar(
      el,
      '--chat-panel-height',
      state.effectiveLayout === 'bottom' ? state.effectiveChatHeight : 0
    )
    writeCssVar(
      el,
      '--chat-panel-width',
      state.effectiveLayout === 'right' ? state.effectiveChatWidth : 0
    )
  }
}

export function applyRaw(
  patch: Partial<RawGeometryInputs>,
  options?: { forcePulse?: boolean }
): DesktopPadGeometryState {
  const nextRaw: RawGeometryInputs = { ...raw, ...patch }
  // Clear tight-band Wide TOC pin synchronously once `.editor` widens past 1080px.
  if (nextRaw.tocPinnedWideInTightBand && nextRaw.editorWidth >= RIGHT_DOCK_WIDE_TOC_MIN_VIEWPORT) {
    nextRaw.tocPinnedWideInTightBand = false
  }
  // Auto-latch session inspector visibility on first Full Chat entry with a measured viewport.
  if (
    nextRaw.chatOpen &&
    nextRaw.desktopLayout === 'full' &&
    nextRaw.inspectorOpen === null &&
    nextRaw.editorWidth > 0
  ) {
    nextRaw.inspectorOpen = nextRaw.editorWidth >= INSPECTOR_AUTO_OPEN_MIN_VIEWPORT
  }

  const prevState = useDesktopPadGeometry.getState()
  const nextState = deriveState(nextRaw)
  raw = nextRaw

  const layoutOrRailChanged =
    prevState.effectiveLayout !== nextState.effectiveLayout ||
    prevState.effectiveTocIsRail !== nextState.effectiveTocIsRail ||
    prevState.inspectorMode !== nextState.inspectorMode

  // Pulse synchronously BEFORE `setState()` so Virtuoso children never observe a layout
  // change before the transition gate closes.
  if (options?.forcePulse || layoutOrRailChanged) {
    transitionGate.pulse()
  }

  if (!shallow(prevState, nextState)) {
    useDesktopPadGeometry.setState(nextState)
  }

  syncCssVars(nextState)
  return nextState
}

export const desktopPadGeometryActions = {
  syncChatOpen(
    open: boolean,
    nextLayout?: DesktopChatLayout | 'preferred',
    options?: { persistDock?: boolean }
  ): EffectiveDesktopChatLayout {
    if (!open) {
      const next = applyRaw({
        chatOpen: false,
        desktopLayout: raw.preferredDock,
        isSettlingChat: false,
        activeDrag: isChatActiveDrag(raw.activeDrag) ? 'none' : raw.activeDrag
      })
      return next.effectiveLayout
    }

    const desiredLayout: DesktopChatLayout =
      nextLayout === 'preferred'
        ? raw.preferredDock
        : (nextLayout ?? (raw.chatOpen ? raw.desktopLayout : raw.preferredDock))

    const persistDock =
      Boolean(options?.persistDock) && (desiredLayout === 'bottom' || desiredLayout === 'right')
    if (persistDock) {
      persistDesktopChatDock(desiredLayout)
    }

    const next = applyRaw(
      {
        chatOpen: true,
        desktopLayout: desiredLayout,
        ...(persistDock ? { preferredDock: desiredLayout } : {}),
        ...(desiredLayout === 'right' ? { tocPinnedWideInTightBand: false } : {})
      },
      options?.persistDock ? { forcePulse: true } : undefined
    )
    return next.effectiveLayout
  },

  setDesktopLayout(target: DesktopChatLayout, persistDock = false): boolean {
    const prev = useDesktopPadGeometry.getState()
    if (target === 'right' && !prev.canDockRight) return false

    if (persistDock && (target === 'bottom' || target === 'right')) {
      persistDesktopChatDock(target)
    }

    const patch: Partial<RawGeometryInputs> = {
      desktopLayout: target,
      ...(persistDock && (target === 'bottom' || target === 'right')
        ? { preferredDock: target }
        : {}),
      ...(target === 'right' ? { tocPinnedWideInTightBand: false } : {})
    }

    const next = applyRaw(patch, { forcePulse: true })
    return (
      prev.effectiveLayout !== next.effectiveLayout ||
      prev.desktopLayout !== next.desktopLayout ||
      (persistDock && prev.preferredDock !== next.preferredDock)
    )
  },

  pulseTransition(durationMs = DESKTOP_LAYOUT_TRANSITION_GATE_MS): void {
    transitionGate.pulse(durationMs)
  },

  syncViewportMetrics(editorWidth: number, viewportHeight?: number): void {
    const patch: Partial<RawGeometryInputs> = { editorWidth }
    if (viewportHeight !== undefined) patch.viewportHeight = viewportHeight
    applyRaw(patch)
  },

  toggleTocRail(): void {
    const { effectiveTocIsRail, autoCollapsedTocToRail } = useDesktopPadGeometry.getState()
    if (effectiveTocIsRail) {
      applyRaw({
        tocMode: 'wide',
        ...(autoCollapsedTocToRail ? { tocPinnedWideInTightBand: true } : {})
      })
    } else {
      applyRaw({ tocMode: 'rail', tocPinnedWideInTightBand: false })
    }
  },

  setInspectorOpen(open: boolean): boolean {
    const prev = useDesktopPadGeometry.getState()
    const next = applyRaw({ inspectorOpen: open })
    return prev.inspectorMode !== next.inspectorMode
  },

  toggleInspector(): boolean {
    const current = useDesktopPadGeometry.getState()
    if (current.effectiveLayout !== 'full') return false
    const nextOpen = current.inspectorMode === 'closed'
    applyRaw({ inspectorOpen: nextOpen })
    return nextOpen
  },

  setInspectorTab(tab: ChannelDetailsTab): void {
    if (raw.inspectorTab === tab) return
    applyRaw({ inspectorTab: tab })
  },

  /** Resets session inspector state (for unit tests). */
  resetInspectorForTests(): void {
    applyRaw({ inspectorOpen: null, inspectorTab: 'section' })
  }
}
