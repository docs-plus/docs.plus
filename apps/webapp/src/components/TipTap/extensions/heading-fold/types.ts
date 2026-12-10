import type { DecorationSet } from '@tiptap/pm/view'

export type FoldAnimationPhase = 'folding' | 'unfolding'
export type FoldCrinklePhase = FoldAnimationPhase | 'folded'
export type FoldAnimationMode = 'bounded' | 'compositor'
export type PaperHoverTarget = 'rest' | 'hover' | 'press'

export interface PaperHoverSnapshot {
  height?: number
  backShade?: number
  frontShade?: number
}

export interface PaperHoverConfig {
  restHeight: number
  pleatCount: number
  allowLayoutPeek: boolean
}

export interface PaperHoverController {
  setTarget: (target: PaperHoverTarget) => void
  /** Stops any active hover rAF and returns exact live height + shade if currently opened. */
  stopAndRead: () => PaperHoverSnapshot
  /** Resets synchronously (e.g. on destroy or instant fold). */
  reset: () => void
}

export interface FoldLiveState {
  openHeight: number
  totalHeight: number
  pleatThetas: number[]
}

export interface PaperFoldAnimationHandle {
  cancel: () => void
  getCurrentState: () => FoldLiveState
}

export type HeadingFoldMeta =
  | {
      type: 'toggle'
      id: string
      contentHeight?: number
      trailingBlocks?: number
      topGap?: number
      /** Crinkle click/keyboard is an unfold-only control; ignore if already unfolding. */
      unfoldOnly?: boolean
      /** Triggered via keyboard on the crinkle — restore focus once unfold finishes. */
      restoreFocus?: boolean
      /** Skip animation (used automatically under prefers-reduced-motion). */
      instant?: boolean
      /** Announce fold/unfold politely via AppLiveAnnouncer. */
      announce?: boolean
    }
  | { type: 'set'; ids: Set<string>; persist?: boolean }
  | { type: 'endAnimation'; id: string; expectedPhase?: FoldAnimationPhase }
  | { type: 'reveal'; ids: Set<string> }

export interface HeadingFoldOptions {
  documentId: string
  onFoldChange?: (foldedIds: Set<string>) => void
}

export interface HeadingFoldPluginOptions {
  documentId: string
  initialFoldedIds: Set<string>
  onFoldChange?: (foldedIds: Set<string>) => void
}

export interface FoldMetrics {
  height: number
  trailingBlocks: number
  topGap?: number
  /** True when `height` came from `estimateBlockHeight` on a cold-loaded / filter-folded section. */
  estimated?: boolean
}

export interface FoldAnnouncement {
  id: string
  folded: boolean
}

export interface HeadingFoldState {
  foldedIds: Set<string>
  foldMetrics: Map<string, FoldMetrics>
  animating: Map<string, FoldAnimationPhase>
  decos: DecorationSet
  skipPersist: boolean
  /** Saved folds a heading link opened for this session. The save still counts them folded. */
  sessionOpen: Set<string>
  /** Ephemeral one-transaction polite announcement payload (consumed once in view.update). */
  announcement: FoldAnnouncement | null
}

export interface SectionScanResult {
  headingPos: number
  headingEnd: number
  headingLevel: number
  headingText: string
  sectionTo: number
  bodyCount: number
  lastBodyPos: number
  trailingBlocks: number
  estimatedHeight: number
}

export interface MeasuredSectionFold {
  section: SectionScanResult
  contentHeight: number
  /** True when the heading sits above the scroll viewport while its body overlaps it. */
  headingAboveViewport: boolean
  /** True when the entire section sits outside the scroll viewport (above or below). */
  sectionFullyOffscreen: boolean
  /** True when the entire section sits completely above the scroll viewport. */
  sectionAboveViewport: boolean
  headingEl: HTMLElement | null
  scrollerEl: HTMLElement | null
  headingTopDelta: number
}

export interface CapturedBlock {
  el: HTMLElement
  yTop: number
  yBottom: number
  elCount: number
  /** Horizontal scroll offsets captured from live `<pre>`/`.tableWrapper` elements before cloning. */
  scrollOffsets?: Array<{ index: number; left: number }>
}

export interface FoldContentSnapshot {
  /** Sanitized DOM blocks with exact vertical bounds relative to `crinkleZeroTop`. */
  blocks: CapturedBlock[]
  /** Exact vertical gap (px) between the heading bottom (+ margin) and the first body block. */
  topGap: number
  /** Exact open animation height (px), clamped to the visible viewport window. */
  openHeight: number
  /** True when the section is taller than `openHeight` (viewport-clipped bottom edge). */
  clipped: boolean
}

export interface PlayPaperFoldOptions {
  el: HTMLElement
  stackEl: HTMLElement
  direction: FoldAnimationPhase
  openHeight: number
  restHeight: number
  pleatCount: number
  animMode: FoldAnimationMode
  /** Exact instantaneous state when reversing mid-animation. */
  fromState?: FoldLiveState
  /** Live resting hover/active visual stack height (px) sampled right before clicking unfold. */
  fromVisualHeight?: number
  /** Live resting hover/active back/front shade opacities sampled right before clicking unfold. */
  fromBackShade?: number
  fromFrontShade?: number
  onComplete: () => void
}

export interface FoldWidgetEntry {
  el: HTMLElement
  stackEl: HTMLElement
  pleatCount: number
  hover: PaperHoverController
}

export interface ActiveFoldAnim {
  el: HTMLElement | null
  phase: FoldAnimationPhase
  handle: PaperFoldAnimationHandle
}
