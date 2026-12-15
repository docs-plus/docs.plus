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

export type FoldOverrideOwner = 'filter' | 'history-section' | 'full-read'
export type TransientRevealOwner = 'caret-find'

export interface ToggleFoldOptions {
  contentHeight?: number
  trailingBlocks?: number
  topGap?: number
  /** Crinkle click/keyboard is an unfold-only control; ignore if already unfolding. */
  unfoldOnly?: boolean
  /** Skip animation (used automatically under prefers-reduced-motion). */
  instant?: boolean
  /** Announce fold/unfold politely via AppLiveAnnouncer. */
  announce?: boolean
}

export interface FoldOverridePatch {
  add?: Iterable<string>
  remove?: Iterable<string>
}

export type HeadingFoldOp =
  | ({ type: 'toggle'; id: string } & ToggleFoldOptions)
  | { type: 'foldAll'; ids?: ReadonlySet<string> }
  | { type: 'unfoldAll' }
  | { type: 'reveal'; ids: ReadonlySet<string> }
  | { type: 'setOverride'; owner: FoldOverrideOwner; ids: ReadonlySet<string> }
  | {
      type: 'patchOverride'
      owner: FoldOverrideOwner
      add?: ReadonlySet<string>
      remove?: ReadonlySet<string>
    }
  | { type: 'clearOverride'; owner: FoldOverrideOwner }
  | { type: 'setTransientReveal'; owner: TransientRevealOwner; ids: ReadonlySet<string> }
  | { type: 'clearTransientReveal'; owner: TransientRevealOwner }

export type HeadingFoldMeta = readonly HeadingFoldOp[]

/** Internal op union including animation completion (dispatched by the plugin view only). */
export type InternalFoldOp =
  HeadingFoldOp | { type: 'endAnimation'; id: string; expectedPhase?: FoldAnimationPhase }

export interface HeadingFoldOptions {
  documentId: string
  /** When false (read-only History snapshots), keep fold layers intact across version switches. */
  pruneStale?: boolean
  onFoldChange?: (foldedIds: ReadonlySet<string>) => void
}

export interface HeadingFoldPluginOptions extends HeadingFoldOptions {
  initialFoldedIds: ReadonlySet<string>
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

export interface FoldSnapshot {
  foldedIds: ReadonlySet<string>
  animating: ReadonlyMap<string, FoldAnimationPhase>
}

export interface HeadingFoldState {
  /** Persisted layer: user's saved fold set. Only layer ever written to storage. */
  baseFolded: ReadonlySet<string>
  /** Session-only reveals (heading links / step jumps) subtracted from `baseFolded` when no override is active. */
  sessionRevealed: ReadonlySet<string>
  /** Session-only overrides replacing `baseFolded \ sessionRevealed`. Precedence: `'full-read' > 'history-section' > 'filter'`. */
  overrides: ReadonlyMap<FoldOverrideOwner, ReadonlySet<string>>
  /** Transient reveals subtracted last on top of whichever baseline is active (e.g. `'caret-find'`). */
  transientReveal: ReadonlyMap<TransientRevealOwner, ReadonlySet<string>>
  /** Derived effective fold set (reference-stable across non-fold edits). */
  foldedIds: ReadonlySet<string>
  foldMetrics: ReadonlyMap<string, FoldMetrics>
  animating: ReadonlyMap<string, FoldAnimationPhase>
  decos: DecorationSet
  /** Ephemeral one-transaction polite announcement payload (consumed once in view.update). */
  announcement: FoldAnnouncement | null
}

export type FoldCoreState = Omit<HeadingFoldState, 'decos' | 'announcement'>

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
