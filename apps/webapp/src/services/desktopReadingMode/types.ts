import type { TocOutlineNode } from '@types'

export type FullReadThemeChoice = 'app' | 'dark' | 'light'

export interface FullReadSectionState {
  /** Zero-based index of the current section (`-1` when the document has no headings). */
  index: number
  count: number
  current: TocOutlineNode | null
  hasPrev: boolean
  hasNext: boolean
}

export interface FullReadController {
  fullRead: boolean
  scale: number
  canDecreaseScale: boolean
  canIncreaseScale: boolean
  decreaseScale: () => void
  increaseScale: () => void
  themeChoice: FullReadThemeChoice
  resolvedDataTheme: string | undefined
  cycleTheme: () => void
  sectionState: FullReadSectionState
  stepPrev: () => void
  stepNext: () => void
  exit: () => void
}

export type FullscreenOwner = 'full-read' | 'present-qr'

export interface FullscreenElementTarget {
  requestFullscreen?: () => Promise<void> | void
}

export interface FullscreenDocument {
  readonly fullscreenElement: Element | null
  readonly documentElement?: FullscreenElementTarget | null
  exitFullscreen?: () => Promise<void>
  querySelector?: (selector: string) => Element | null
}

export interface BrowserFullscreenReleaseOptions {
  /** Clear ownership without invoking `doc.exitFullscreen()` (e.g. after browser-initiated exit). */
  skipBrowserExit?: boolean
}

export interface BrowserFullscreenController {
  /**
   * Acquires browser fullscreen for `owner` on `element` (defaults to `doc.documentElement`).
   * Returns `false` if fullscreen is already active, another request is in flight, or the API
   * is unavailable / denied. If `release(owner)` runs while pending, exits fullscreen on resolve.
   */
  acquire: (owner: FullscreenOwner, element?: FullscreenElementTarget | null) => Promise<boolean>
  /**
   * Releases browser fullscreen only if `owner` currently holds or is acquiring it.
   * Never exits fullscreen owned by another feature or triggered directly by the browser.
   */
  release: (owner: FullscreenOwner, options?: BrowserFullscreenReleaseOptions) => Promise<void>
  /** True when `owner` currently holds or has an in-flight request for browser fullscreen. */
  owns: (owner: FullscreenOwner) => boolean
  /** True when browser fullscreen is currently active (`doc.fullscreenElement != null`). */
  isActive: () => boolean
}

export interface SetDesktopPadModeOptions {
  announce?: boolean
}

export interface EnterFullReadModeOptions {
  fullscreen?: BrowserFullscreenController
}

export interface ExitFullReadModeOptions {
  announce?: boolean
  skipFullscreenExit?: boolean
  fullscreen?: BrowserFullscreenController
}

export interface HandleFullReadFullscreenChangeOptions {
  fullscreen?: BrowserFullscreenController
  doc?: FullscreenDocument | null
}

export interface ViewingModeEditGuardOptions {
  enabled: boolean
}
