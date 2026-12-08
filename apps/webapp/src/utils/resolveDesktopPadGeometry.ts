import type { DesktopChatDockSide, DesktopChatLayout } from '@types'

/** The pad's one `<main>` landmark. Each pad layout renders it as its editor scroll well. */
export const PAD_MAIN_ID = 'pad-main'
/** The desktop chatroom landmark target used when Full Chat Mode covers `#pad-main`. */
export const PAD_CHAT_REGION_ID = 'pad-chat-region'

export const TOC_MIN_WIDTH = 240
export const TOC_DEFAULT_WIDTH = 320
export const TOC_RAIL_WIDTH = 32
export const TOC_SNAP_WIDTH = 120
/** Max TOC width as a fraction of the editor workspace (`.editor` row) outside Full Chat. */
export const TOC_MAX_WIDTH_RATIO = 0.46
/** Max TOC width as a fraction of `.editor` while acting as the Full Chat channel sidebar. */
export const TOC_FULL_MAX_WIDTH_RATIO = 0.4
/** Soft lower bound when gently trimming an uncustomized 320px TOC on 1280–1399px laptops. */
export const TOC_SOFT_TRIM_MIN = 260
export const TOC_WIDTH_STORAGE_KEY = 'docsy:toc-width'

/** Hard minimum document column width (preserves readable sheet + 48px straddle gutter). */
export const MIN_DOC_WIDTH = 480
/** Preferred document width before softly trimming an uncustomized 320px TOC on 13"/14" laptops. */
export const MIN_DOC_PREFERRED = 600

export const CHAT_MIN_HEIGHT = 320
/** Same ratio as `TOC_SNAP_WIDTH` / `TOC_MIN_WIDTH` (120 / 240). */
export const CHAT_SNAP_HEIGHT = Math.floor(CHAT_MIN_HEIGHT / 2)
export const CHAT_MAX_HEIGHT = 1200
export const CHAT_DEFAULT_HEIGHT = 410
export const CHAT_HEIGHT_STORAGE_KEY = 'docsy:chat-height'

export const CHAT_MIN_WIDTH = 360
/** Half of `CHAT_MIN_WIDTH`, matching the Bottom Dock and TOC snap ratio. */
export const CHAT_SNAP_WIDTH = Math.floor(CHAT_MIN_WIDTH / 2)
export const CHAT_MAX_WIDTH = 720
export const CHAT_DEFAULT_WIDTH = 420
export const CHAT_MAX_WIDTH_RATIO = 0.55
export const CHAT_WIDTH_STORAGE_KEY = 'docsy:chat-width'
export const CHAT_DOCK_STORAGE_KEY = 'docsy:chat-dock'

/** Minimum Full Chat feed column width when docked Channel details is open. */
export const CHAT_FULL_FEED_MIN_WIDTH = 520
export const INSPECTOR_MIN_WIDTH = 300
export const INSPECTOR_DEFAULT_WIDTH = 320
/** Minimum `.editor` width where Channel details docks side-by-side instead of overlaying. */
export const INSPECTOR_DOCK_MIN_VIEWPORT = 1180
/** Minimum `.editor` width where Channel details auto-opens on first Full Chat entry. */
export const INSPECTOR_AUTO_OPEN_MIN_VIEWPORT = 1280
/** Below this `.editor` width in Full Chat, an uncustomized 320px TOC softly trims to 260px. */
export const FULL_CHAT_SOFT_TRIM_MAX_VIEWPORT = 960

export type FullChatInspectorMode = 'closed' | 'docked' | 'overlay'
export type ChannelDetailsTab = 'section' | 'people' | 'media'

/** Minimum `.editor` width where Wide TOC (240) + Doc (480) + Right Dock (360) coexist. */
export const RIGHT_DOCK_WIDE_TOC_MIN_VIEWPORT = TOC_MIN_WIDTH + MIN_DOC_WIDTH + CHAT_MIN_WIDTH
/** Minimum `.editor` width where Tick rail (32) + Doc (480) + Right Dock (360) coexist. */
export const RIGHT_DOCK_RAIL_MIN_VIEWPORT = TOC_RAIL_WIDTH + MIN_DOC_WIDTH + CHAT_MIN_WIDTH

export type DesktopTocMode = 'wide' | 'rail' | 'drag' | 'settle-to-rail' | 'settle-to-wide'

export interface DesktopPadGeometryInput {
  editorWidth: number
  viewportHeight?: number
  tocMode: DesktopTocMode
  tocLastWideWidth: number
  chatOpen: boolean
  desktopLayout: DesktopChatLayout
  preferredDock: DesktopChatDockSide
  chatStoredWidth: number
  chatStoredHeight?: number
  tocPinnedWideInTightBand: boolean
  /** Session-only Full Chat right inspector preference (`false` when omitted). */
  inspectorOpen?: boolean
}

export interface DesktopPadGeometry {
  effectiveChatLayout: DesktopChatLayout
  effectiveTocIsRail: boolean
  /** True when the 872–1079px tight band collapsed Wide TOC into Tick rail automatically. */
  autoCollapsedTocToRail: boolean
  effectiveTocWidth: number
  effectiveChatWidth: number
  /** Feed column width inside Full Chat (equals `effectiveChatWidth` outside docked inspector). */
  effectiveFeedWidth: number
  /** Full Chat Channel details panel mode (`closed` outside Full Chat). */
  inspectorMode: FullChatInspectorMode
  /** Resolved width of `<aside id="pad-chat-details">` (`0` when closed). */
  effectiveInspectorWidth: number
  /** Derived `min(chatStoredHeight, chatMaxHeight)` — shrinking window never clobbers stored height. */
  effectiveChatHeight: number
  tocMaxWidth: number
  chatMaxWidth: number
  chatMaxHeight: number
  canDockRight: boolean
  isTightBand: boolean
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max))

export const getTocMaxWidth = (containerWidth: number): number => {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return TOC_DEFAULT_WIDTH
  return Math.max(TOC_MIN_WIDTH, Math.floor(containerWidth * TOC_MAX_WIDTH_RATIO))
}

export const clampTocWidth = (width: number, containerWidth: number): number => {
  const max = getTocMaxWidth(containerWidth)
  return Math.min(max, Math.max(TOC_MIN_WIDTH, width))
}

export const computeChatMaxHeight = (viewportHeight: number): number => {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return CHAT_MAX_HEIGHT
  return Math.max(CHAT_MIN_HEIGHT, Math.round(Math.min(CHAT_MAX_HEIGHT, viewportHeight * 0.85)))
}

/** Resolves the dock side to land on when exiting Full Chat Mode without clobbering `preferredDock`. */
export const resolveReturnDock = (
  preferredDock: DesktopChatDockSide,
  canDockRight: boolean
): DesktopChatDockSide => (preferredDock === 'right' && !canDockRight ? 'bottom' : preferredDock)

/** Resolves the opposite dock side for `flip-dock` from either Full Chat or a docked state. */
export const resolveFlipDockTarget = (
  effectiveLayout: DesktopChatLayout | 'closed',
  preferredDock: DesktopChatDockSide
): DesktopChatDockSide => {
  const currentDock = effectiveLayout === 'full' ? preferredDock : effectiveLayout
  return currentDock === 'right' ? 'bottom' : 'right'
}

const resolveValidPx = (
  value: number | undefined,
  min: number,
  fallback: number,
  max?: number
): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min
    ? max !== undefined
      ? Math.min(max, value)
      : value
    : fallback

const computeRightDockMaxWidth = (stageWidth: number, effectiveTocIsRail: boolean): number => {
  if (stageWidth <= 0) return CHAT_MAX_WIDTH
  const railInset = effectiveTocIsRail ? TOC_RAIL_WIDTH : 0
  return Math.max(
    CHAT_MIN_WIDTH,
    Math.min(
      CHAT_MAX_WIDTH,
      Math.floor(stageWidth * CHAT_MAX_WIDTH_RATIO),
      stageWidth - railInset - MIN_DOC_WIDTH
    )
  )
}

/**
 * Pure desktop pad geometry solver shared across TOC resize, Right Dock resize,
 * Bottom Dock height clamping, breakpoint degradation, and Full Chat Mode promotion.
 * Never reads or writes storage.
 */
export function resolveDesktopPadGeometry(input: DesktopPadGeometryInput): DesktopPadGeometry {
  const {
    editorWidth,
    viewportHeight = 0,
    tocMode,
    tocLastWideWidth,
    chatOpen,
    desktopLayout,
    preferredDock,
    chatStoredWidth,
    chatStoredHeight,
    tocPinnedWideInTightBand,
    inspectorOpen = false
  } = input

  const hasMeasuredWidth = Number.isFinite(editorWidth) && editorWidth > 0
  const canDockRight = !hasMeasuredWidth || editorWidth >= RIGHT_DOCK_RAIL_MIN_VIEWPORT
  const isTightBand =
    hasMeasuredWidth &&
    editorWidth >= RIGHT_DOCK_RAIL_MIN_VIEWPORT &&
    editorWidth < RIGHT_DOCK_WIDE_TOC_MIN_VIEWPORT
  const userRail = tocMode === 'rail'
  const userSettlingToRail = tocMode === 'settle-to-rail'
  const desiredToc = resolveValidPx(tocLastWideWidth, TOC_MIN_WIDTH, TOC_DEFAULT_WIDTH)
  const desiredChat = resolveValidPx(
    chatStoredWidth,
    CHAT_MIN_WIDTH,
    CHAT_DEFAULT_WIDTH,
    CHAT_MAX_WIDTH
  )
  const chatMaxHeight = computeChatMaxHeight(viewportHeight)
  const effectiveChatHeight = clamp(
    resolveValidPx(chatStoredHeight, CHAT_MIN_HEIGHT, CHAT_DEFAULT_HEIGHT, CHAT_MAX_HEIGHT),
    CHAT_MIN_HEIGHT,
    chatMaxHeight
  )

  let effectiveChatLayout: DesktopChatLayout = chatOpen ? desktopLayout : preferredDock
  let effectiveTocIsRail = userRail

  if (chatOpen) {
    if (desktopLayout === 'full') {
      effectiveChatLayout = 'full'
      effectiveTocIsRail = false
    } else if (desktopLayout === 'bottom' || !canDockRight) {
      effectiveChatLayout = 'bottom'
      effectiveTocIsRail = userRail
    } else if (isTightBand) {
      if (tocPinnedWideInTightBand && !userRail && !userSettlingToRail) {
        effectiveChatLayout = 'bottom'
        effectiveTocIsRail = false
      } else {
        effectiveChatLayout = 'right'
        effectiveTocIsRail = true
      }
    } else {
      effectiveChatLayout = 'right'
      effectiveTocIsRail = userRail
    }
  }

  const autoCollapsedTocToRail = effectiveTocIsRail && !userRail && !userSettlingToRail
  const base = {
    effectiveChatLayout,
    effectiveTocIsRail,
    autoCollapsedTocToRail,
    effectiveChatHeight,
    chatMaxHeight,
    canDockRight,
    isTightBand
  }

  // 1. Full Chat Mode: Wide TOC (capped at 40%) + Full Chat across the rest of `.editor`,
  //    plus optional docked (>= 1180px) or overlay (< 1180px) Channel details inspector.
  if (chatOpen && effectiveChatLayout === 'full') {
    const tocMaxWidth = hasMeasuredWidth
      ? Math.max(TOC_MIN_WIDTH, Math.floor(editorWidth * TOC_FULL_MAX_WIDTH_RATIO))
      : TOC_DEFAULT_WIDTH

    let nextToc = clamp(desiredToc, TOC_MIN_WIDTH, tocMaxWidth)
    // Soft-trim an uncustomized 320px TOC toward 260px on narrow Full Chat viewports (< 960px).
    if (
      hasMeasuredWidth &&
      editorWidth < FULL_CHAT_SOFT_TRIM_MAX_VIEWPORT &&
      desiredToc === TOC_DEFAULT_WIDTH
    ) {
      nextToc = Math.min(nextToc, TOC_SOFT_TRIM_MIN)
    }

    if (!inspectorOpen) {
      const effectiveChatWidth = hasMeasuredWidth ? Math.max(0, editorWidth - nextToc) : 0
      return {
        ...base,
        effectiveTocWidth: nextToc,
        effectiveChatWidth,
        effectiveFeedWidth: effectiveChatWidth,
        inspectorMode: 'closed',
        effectiveInspectorWidth: 0,
        tocMaxWidth,
        chatMaxWidth: effectiveChatWidth
      }
    }

    if (!hasMeasuredWidth || editorWidth < INSPECTOR_DOCK_MIN_VIEWPORT) {
      const effectiveChatWidth = hasMeasuredWidth ? Math.max(0, editorWidth - nextToc) : 0
      const overlayCap =
        hasMeasuredWidth && editorWidth < FULL_CHAT_SOFT_TRIM_MAX_VIEWPORT
          ? INSPECTOR_MIN_WIDTH
          : INSPECTOR_DEFAULT_WIDTH
      const effectiveInspectorWidth = hasMeasuredWidth
        ? Math.min(overlayCap, Math.max(INSPECTOR_MIN_WIDTH, effectiveChatWidth - 48))
        : INSPECTOR_DEFAULT_WIDTH
      return {
        ...base,
        effectiveTocWidth: nextToc,
        effectiveChatWidth,
        effectiveFeedWidth: effectiveChatWidth,
        inspectorMode: 'overlay',
        effectiveInspectorWidth,
        tocMaxWidth,
        chatMaxWidth: effectiveChatWidth
      }
    }

    // Docked inspector (>= 1180px): 320px at >= 1200px, 300px at 1180–1199px.
    // Preserve the 520px feed floor by trimming inspector toward 300px first, then TOC toward 240px.
    let nextInspector = editorWidth >= 1200 ? INSPECTOR_DEFAULT_WIDTH : INSPECTOR_MIN_WIDTH
    const overflow = nextToc + nextInspector + CHAT_FULL_FEED_MIN_WIDTH - editorWidth
    if (overflow > 0) {
      const inspectorReduction = Math.min(overflow, nextInspector - INSPECTOR_MIN_WIDTH)
      nextInspector -= inspectorReduction
      const remaining = overflow - inspectorReduction
      if (remaining > 0) {
        nextToc = Math.max(TOC_MIN_WIDTH, nextToc - remaining)
      }
    }

    const effectiveChatWidth = Math.max(0, editorWidth - nextToc)
    const effectiveFeedWidth = Math.max(0, effectiveChatWidth - nextInspector)
    return {
      ...base,
      effectiveTocWidth: nextToc,
      effectiveChatWidth,
      effectiveFeedWidth,
      inspectorMode: 'docked',
      effectiveInspectorWidth: nextInspector,
      tocMaxWidth,
      chatMaxWidth: effectiveChatWidth
    }
  }

  // 2. Right Dock + Wide TOC (>= 1080px): share horizontal budget while preserving the 480px doc floor.
  if (chatOpen && effectiveChatLayout === 'right' && !effectiveTocIsRail) {
    if (!hasMeasuredWidth) {
      return {
        ...base,
        effectiveTocWidth: desiredToc,
        effectiveChatWidth: desiredChat,
        effectiveFeedWidth: desiredChat,
        inspectorMode: 'closed',
        effectiveInspectorWidth: 0,
        tocMaxWidth: TOC_DEFAULT_WIDTH,
        chatMaxWidth: CHAT_MAX_WIDTH
      }
    }

    const ratioTocCap = getTocMaxWidth(editorWidth)
    const hardTocCap = Math.max(
      TOC_MIN_WIDTH,
      Math.min(ratioTocCap, editorWidth - MIN_DOC_WIDTH - CHAT_MIN_WIDTH)
    )

    let nextToc = clamp(desiredToc, TOC_MIN_WIDTH, hardTocCap)
    let nextChat = desiredChat

    // On 1280–1399px laptops with an uncustomized 320px TOC, gently trim TOC toward 260px
    // before letting the document column dip below 600px — keeps 420px Right Dock intact.
    if (desiredToc === TOC_DEFAULT_WIDTH && editorWidth - nextToc - nextChat < MIN_DOC_PREFERRED) {
      const softTarget = editorWidth - MIN_DOC_PREFERRED - nextChat
      nextToc = clamp(softTarget, TOC_SOFT_TRIM_MIN, nextToc)
    }

    // Hard 480px document floor: clamp TOC toward 240px first, then Right Dock toward 360px.
    const overflow = nextToc + nextChat + MIN_DOC_WIDTH - editorWidth
    if (overflow > 0) {
      const tocReduction = Math.min(overflow, nextToc - TOC_MIN_WIDTH)
      nextToc -= tocReduction
      const remaining = overflow - tocReduction
      if (remaining > 0) {
        nextChat = Math.max(CHAT_MIN_WIDTH, nextChat - remaining)
      }
    }

    const stageWidth = Math.max(0, editorWidth - nextToc)
    const chatMaxWidth = computeRightDockMaxWidth(stageWidth, false)
    const effectiveChatWidth = clamp(nextChat, CHAT_MIN_WIDTH, chatMaxWidth)
    const tocMaxWidth = Math.max(
      TOC_MIN_WIDTH,
      Math.min(ratioTocCap, editorWidth - MIN_DOC_WIDTH - effectiveChatWidth)
    )

    return {
      ...base,
      effectiveTocWidth: nextToc,
      effectiveChatWidth,
      effectiveFeedWidth: effectiveChatWidth,
      inspectorMode: 'closed',
      effectiveInspectorWidth: 0,
      tocMaxWidth,
      chatMaxWidth
    }
  }

  // 3. Closed, Bottom Dock, or Right Dock + Tick rail: standard 46% Wide TOC cap (or 32px Tick rail).
  const tocMaxWidth = getTocMaxWidth(editorWidth)
  const effectiveTocWidth = effectiveTocIsRail
    ? TOC_RAIL_WIDTH
    : clamp(desiredToc, TOC_MIN_WIDTH, tocMaxWidth)
  const stageWidth = hasMeasuredWidth
    ? effectiveTocIsRail
      ? editorWidth
      : Math.max(0, editorWidth - effectiveTocWidth)
    : 0
  const chatMaxWidth = hasMeasuredWidth
    ? computeRightDockMaxWidth(stageWidth, effectiveTocIsRail)
    : CHAT_MAX_WIDTH
  const effectiveChatWidth = clamp(desiredChat, CHAT_MIN_WIDTH, chatMaxWidth)

  return {
    ...base,
    effectiveTocWidth,
    effectiveChatWidth,
    effectiveFeedWidth: effectiveChatWidth,
    inspectorMode: 'closed',
    effectiveInspectorWidth: 0,
    tocMaxWidth,
    chatMaxWidth
  }
}

export interface SashReleaseInput {
  intended: number
  painted: number
  minSize: number
  snapSize: number
  maxSize: number
  /** Target size when hidden/collapsed: `TOC_RAIL_WIDTH` (32) for TOC, `0` for Chat. */
  collapsedSize: number
  reducedMotion: boolean
  /** True in Full Chat Mode for TOC (floors at `minSize`, never snaps to rail). */
  disableSnapToHide?: boolean
}

export type SashReleaseStep =
  | { action: 'hide-now'; size: number }
  | { action: 'settle-hide'; targetSize: number }
  | { action: 'abort-now'; size: number }
  | { action: 'settle-min'; targetSize: number }
  | { action: 'commit'; size: number }

/**
 * Unified release decision for TOC, Bottom Dock, and Right Dock sashes.
 * Below `snapSize` collapses, between `snapSize` and `minSize` bounces to `minSize`,
 * and at or above `minSize` commits the clamped painted size.
 */
export function stepSashRelease(input: SashReleaseInput): SashReleaseStep {
  const {
    intended,
    painted,
    minSize,
    snapSize,
    maxSize,
    collapsedSize,
    reducedMotion,
    disableSnapToHide = false
  } = input

  if (!disableSnapToHide && intended < snapSize) {
    return reducedMotion || intended <= collapsedSize
      ? { action: 'hide-now', size: collapsedSize }
      : { action: 'settle-hide', targetSize: collapsedSize }
  }

  if (intended < minSize) {
    if (reducedMotion || disableSnapToHide || Math.round(painted) === minSize) {
      return { action: 'abort-now', size: minSize }
    }
    return { action: 'settle-min', targetSize: minSize }
  }

  const clampedMax = Math.max(minSize, maxSize)
  return { action: 'commit', size: Math.round(clamp(painted, minSize, clampedMax)) }
}

export const DESKTOP_LAYOUT_TRANSITION_GATE_MS = 150

export interface TransitionGate {
  beginDrag(tailMs?: number): () => void
  pulse(durationMs?: number): void
  isTransitioning(): boolean
}

/**
 * Token-balanced non-reactive gate (`Set<symbol>` + tail pulse) used to suppress
 * Virtuoso read-cursor advances and edge pagination across sash drags, settles,
 * and layout switches without integer counter leaks.
 */
export function createTransitionGate(
  defaultTailMs = DESKTOP_LAYOUT_TRANSITION_GATE_MS,
  now: () => number = Date.now
): TransitionGate {
  const tokens = new Set<symbol>()
  let pulseUntil = 0

  const pulse = (durationMs = defaultTailMs): void => {
    const nextUntil = now() + durationMs
    if (nextUntil > pulseUntil) pulseUntil = nextUntil
  }

  const beginDrag = (tailMs = defaultTailMs): (() => void) => {
    const token = Symbol('sash-drag')
    tokens.add(token)
    let released = false
    return () => {
      if (released) return
      released = true
      tokens.delete(token)
      pulse(tailMs)
    }
  }

  const isTransitioning = (): boolean => tokens.size > 0 || now() < pulseUntil

  return { beginDrag, pulse, isTransitioning }
}

const readPersistedPx = (key: string, min: number, fallback: number, max?: number): number => {
  try {
    const parsed = parseInt(localStorage.getItem(key) ?? '', 10)
    if (Number.isFinite(parsed) && parsed >= min) {
      return max !== undefined ? clamp(parsed, min, max) : parsed
    }
  } catch {
    // localStorage unavailable — fall through to default
  }
  return max !== undefined ? Math.min(max, fallback) : fallback
}

const persistPx = (key: string, value: number, min: number): void => {
  if (!Number.isFinite(value) || value < min) return
  try {
    localStorage.setItem(key, String(Math.round(value)))
  } catch {
    // private-mode / quota — size stays in memory
  }
}

export const readPersistedTocWidth = (): number =>
  readPersistedPx(TOC_WIDTH_STORAGE_KEY, TOC_MIN_WIDTH, TOC_DEFAULT_WIDTH)

export const persistTocWidth = (width: number): void =>
  persistPx(TOC_WIDTH_STORAGE_KEY, width, TOC_MIN_WIDTH)

export const readPersistedDesktopChatDock = (): DesktopChatDockSide => {
  try {
    const raw = localStorage.getItem(CHAT_DOCK_STORAGE_KEY)
    if (raw === 'right' || raw === 'bottom') return raw
  } catch {
    // localStorage unavailable — keep default
  }
  return 'bottom'
}

export const persistDesktopChatDock = (dock: DesktopChatDockSide): void => {
  try {
    localStorage.setItem(CHAT_DOCK_STORAGE_KEY, dock)
  } catch {
    // private-mode / quota — preference stays in memory
  }
}

export const readPersistedDesktopChatHeight = (maxHeight: number = CHAT_MAX_HEIGHT): number =>
  readPersistedPx(CHAT_HEIGHT_STORAGE_KEY, CHAT_MIN_HEIGHT, CHAT_DEFAULT_HEIGHT, maxHeight)

export const persistDesktopChatHeight = (height: number): void =>
  persistPx(CHAT_HEIGHT_STORAGE_KEY, height, CHAT_MIN_HEIGHT)

export const readPersistedDesktopChatWidth = (): number =>
  readPersistedPx(CHAT_WIDTH_STORAGE_KEY, CHAT_MIN_WIDTH, CHAT_DEFAULT_WIDTH, CHAT_MAX_WIDTH)

export const persistDesktopChatWidth = (width: number): void =>
  persistPx(CHAT_WIDTH_STORAGE_KEY, width, CHAT_MIN_WIDTH)
