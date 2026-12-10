import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

import { getTocId } from '../../shared'
import type { FoldAnimationMode, MeasuredSectionFold, SectionScanResult } from '../types'

/** More folded content → more crinkle pleats, capped for visual rhythm and perf. */
export const MIN_FOLD_PLEATS = 2
export const MAX_FOLD_PLEATS = 4
export const CONTENT_HEIGHT_PER_PLEAT = 150
export const MAX_ESTIMATED_HEIGHT = 540
/** Vertical margin allowance (top + bottom) for a nested resting crinkle strip. */
export const NESTED_CRINKLE_MARGIN_PX = 22
/** Above this many following blocks, keep crinkle height fixed (0 layout frames during animation). */
export const COMPOSITOR_ONLY_TRAILING_BLOCKS = 400
/** Minimum openHeight / restHeight ratio for bounded 3D live-content folding. */
export const BOUNDED_HEIGHT_RATIO = 1.45

/**
 * Maximum vertical slice (in px) animated as a live-content 3D wave accordion.
 * Large sections fold/unfold the full visible viewport window below the heading (+ off-screen buffer)
 * so content never abruptly disappears on Frame 0 and the next heading glides smoothly off/on screen.
 */
export const MAX_FOLD_WINDOW_PX = 1400
const MIN_FOLD_WINDOW_PX = 240
const VIEWPORT_BUFFER_PX = 64

const PLEAT_RESTING_HEIGHT: Record<number, number> = {
  2: 32,
  3: 40,
  4: 48
}

const MOBILE_PLEAT_RESTING_HEIGHT: Record<number, number> = {
  2: 44,
  3: 44,
  4: 50
}

function matchesMedia(query: string): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(query).matches
  )
}

export function isFoldReducedMotion(): boolean {
  return matchesMedia('(prefers-reduced-motion: reduce)')
}

function isCoarsePointer(): boolean {
  return matchesMedia('(pointer: coarse)')
}

function isMobileShell(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('m_mobile')
}

function maxPleatsForDevice(): number {
  if (typeof document === 'undefined') return MAX_FOLD_PLEATS
  const highDprTouch =
    typeof window !== 'undefined' && (window.devicePixelRatio || 1) >= 2.5 && isCoarsePointer()
  // Cap mobile / high-DPR touch devices at 3 pleats (-25% GPU layer VRAM on iOS Safari).
  return isMobileShell() || highDprTouch ? 3 : MAX_FOLD_PLEATS
}

export function pleatCountForHeight(contentHeight: number): number {
  return Math.min(
    maxPleatsForDevice(),
    Math.max(
      MIN_FOLD_PLEATS,
      MIN_FOLD_PLEATS + Math.floor(Math.max(0, contentHeight) / CONTENT_HEIGHT_PER_PLEAT)
    )
  )
}

export function restingHeightForPleats(pleats: number): number {
  const isTouch = isMobileShell() || isCoarsePointer()
  return (isTouch ? MOBILE_PLEAT_RESTING_HEIGHT[pleats] : PLEAT_RESTING_HEIGHT[pleats]) ?? 40
}

/**
 * Selects bounded 3D live-content folding vs zero-layout GPU compositor fallback.
 * Requires >= 1.45x resting height so tiny 1-line sections never grow the page or snap 27° -> 64°.
 */
export function selectAnimMode(contentHeight: number, trailingBlocks: number): FoldAnimationMode {
  if (trailingBlocks > COMPOSITOR_ONLY_TRAILING_BLOCKS) return 'compositor'
  const pleats = pleatCountForHeight(contentHeight)
  const resting = restingHeightForPleats(pleats)
  if (contentHeight < resting * BOUNDED_HEIGHT_RATIO) return 'compositor'
  return 'bounded'
}

/** Single canonical zero-DOM block height estimate used for cold loads and unfold probe batching. */
export function estimateBlockHeight(node: PMNode): number {
  switch (node.type.name) {
    case 'paragraph':
      return Math.max(1, Math.ceil(node.textContent.length / 85)) * 24 + 8
    case 'heading':
      return 38
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
    case 'blockquote':
    case 'codeBlock':
    case 'table':
      return Math.min(200, 56 + node.childCount * 24)
    default:
      return 160
  }
}

/** Returns the first direct child element of `parent` carrying `className`. */
export function findDirectChild(parent: HTMLElement, className: string): HTMLElement | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i]
    if (child instanceof HTMLElement && child.classList.contains(className)) return child
  }
  return null
}

function isScrollableY(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false
  const { overflowY } = getComputedStyle(el)
  return overflowY === 'auto' || overflowY === 'scroll'
}

/** Finds the document pad scroll container (desktop `.editor` or mobile `.editorWrapper`). */
export function findPadScroller(view: EditorView): HTMLElement | null {
  const wrapper = view.dom.closest<HTMLElement>('.editorWrapper')
  if (isScrollableY(wrapper)) return wrapper
  const editor = view.dom.closest<HTMLElement>('.editor')
  if (isScrollableY(editor)) return editor
  return wrapper ?? editor ?? null
}

/** Computes the exact visible window height below a heading inside the pad scroller. */
export function computeMaxFoldWindow(view: EditorView, headingEl: HTMLElement | null): number {
  if (!headingEl) return MAX_FOLD_WINDOW_PX
  const scroller = findPadScroller(view)
  const headingRect = headingEl.getBoundingClientRect()
  const headingMarginBottom = parseFloat(getComputedStyle(headingEl).marginBottom) || 0
  const scrollerRect = scroller?.getBoundingClientRect()
  const winBottom = typeof window !== 'undefined' ? window.innerHeight : 840
  const viewportTop = scrollerRect ? Math.max(0, scrollerRect.top) : 0
  // Clamp against window.innerHeight so full-height/non-clipped scrollers never animate off-screen air.
  const viewportBottom = scrollerRect ? Math.min(scrollerRect.bottom, winBottom) : winBottom

  const effectiveTop = Math.max(viewportTop, headingRect.bottom + headingMarginBottom)
  const spaceBelow = viewportBottom - effectiveTop + VIEWPORT_BUFFER_PX
  return Math.round(Math.min(MAX_FOLD_WINDOW_PX, Math.max(MIN_FOLD_WINDOW_PX, spaceBelow)))
}

/**
 * Estimates the visible vertical height of a section starting at `headingIndex`, counting each
 * nested folded child as its resting crinkle height + vertical margins instead of its hidden body.
 */
export function estimateSectionHeightFromIndex(
  doc: PMNode,
  headingIndex: number,
  headingId: string,
  headingLevel: number,
  nestedFoldedIds: ReadonlySet<string>
): number {
  const count = doc.content.childCount
  let estimated = 0
  for (let j = headingIndex + 1; j < count;) {
    const next = doc.content.child(j)
    if (next.type.name === 'heading' && (next.attrs.level as number) <= headingLevel) break
    if (estimated >= MAX_ESTIMATED_HEIGHT) break

    estimated += estimateBlockHeight(next)
    j++

    if (next.type.name !== 'heading') continue
    const childId = getTocId(next.attrs)
    if (!childId || childId === headingId || !nestedFoldedIds.has(childId)) continue

    const childLevel = next.attrs.level as number
    let childBody = 0
    let childEst = 0
    while (j < count) {
      const inner = doc.content.child(j)
      if (inner.type.name === 'heading' && (inner.attrs.level as number) <= childLevel) break
      if (childEst < MAX_ESTIMATED_HEIGHT) childEst += estimateBlockHeight(inner)
      childBody++
      j++
    }
    if (childBody > 0) {
      const childPleats = pleatCountForHeight(Math.min(childEst, MAX_ESTIMATED_HEIGHT))
      estimated += restingHeightForPleats(childPleats) + NESTED_CRINKLE_MARGIN_PX
    }
  }
  return Math.min(estimated, MAX_ESTIMATED_HEIGHT)
}

export function estimateVisibleSectionHeight(
  doc: PMNode,
  headingId: string,
  nestedFoldedIds: ReadonlySet<string>
): number {
  const count = doc.content.childCount
  for (let i = 0; i < count; i++) {
    const child = doc.content.child(i)
    if (child.type.name !== 'heading' || getTocId(child.attrs) !== headingId) continue
    return estimateSectionHeightFromIndex(
      doc,
      i,
      headingId,
      child.attrs.level as number,
      nestedFoldedIds
    )
  }
  return 0
}

/** Pure ProseMirror scan for one section (0 DOM reads). */
export function scanSectionInDoc(doc: PMNode, headingId: string): SectionScanResult | null {
  let offset = 0
  const count = doc.content.childCount

  for (let i = 0; i < count; i++) {
    const child = doc.content.child(i)
    const pos = offset
    offset += child.nodeSize

    if (child.type.name !== 'heading' || getTocId(child.attrs) !== headingId) {
      continue
    }

    const headingLevel = child.attrs.level as number
    const headingEnd = offset - 1
    let bodyCount = 0
    let lastBodyPos = -1
    let estimatedHeight = 0
    let j = i + 1
    let sectionTo = offset

    while (j < count) {
      const next = doc.content.child(j)
      if (next.type.name === 'heading' && (next.attrs.level as number) <= headingLevel) break
      lastBodyPos = sectionTo
      sectionTo += next.nodeSize
      bodyCount++
      if (estimatedHeight < MAX_ESTIMATED_HEIGHT) {
        estimatedHeight += estimateBlockHeight(next)
      }
      j++
    }

    return {
      headingPos: pos,
      headingEnd,
      headingLevel,
      headingText: child.textContent,
      sectionTo,
      bodyCount,
      lastBodyPos,
      trailingBlocks: count - j,
      estimatedHeight: Math.min(estimatedHeight, MAX_ESTIMATED_HEIGHT)
    }
  }

  return null
}

/** O(1) DOM measurement using `view.nodeDOM(pos)` (immune to widget drift, 0 array allocations). */
export function measureSectionForFold(
  view: EditorView,
  headingId: string,
  precomputedScan?: SectionScanResult | null
): MeasuredSectionFold | null {
  const { doc } = view.state
  const section = precomputedScan !== undefined ? precomputedScan : scanSectionInDoc(doc, headingId)
  if (!section) return null

  const headingDom = view.nodeDOM(section.headingPos)
  const headingEl = headingDom instanceof HTMLElement ? headingDom : null
  if (!headingEl || section.bodyCount === 0) {
    return {
      section,
      contentHeight: 0,
      headingAboveViewport: false,
      sectionFullyOffscreen: false,
      sectionAboveViewport: false,
      headingEl,
      scrollerEl: null,
      headingTopDelta: 0
    }
  }

  const headingRect = headingEl.getBoundingClientRect()
  const headingMarginBottom = parseFloat(getComputedStyle(headingEl).marginBottom) || 0
  const crinkleZeroTop = headingRect.bottom + headingMarginBottom

  let contentHeight = 0
  let sectionBottom = crinkleZeroTop

  if (section.lastBodyPos >= 0) {
    const lastDom = view.nodeDOM(section.lastBodyPos)
    if (
      lastDom instanceof HTMLElement &&
      !lastDom.classList.contains('heading-fold-hidden') &&
      lastDom.getClientRects().length > 0
    ) {
      const lastRect = lastDom.getBoundingClientRect()
      if (lastRect.height > 0 || lastRect.width > 0) {
        contentHeight = Math.max(0, lastRect.bottom - crinkleZeroTop)
        sectionBottom = lastRect.bottom
      }
    }
  }

  // Fallback when trailing blocks are hidden inside a nested folded sub-heading:
  // walk backward inside the section to find the last visible block or its resting crinkle.
  if (contentHeight === 0) {
    const bodyStart = section.headingEnd + 1
    let cursor = doc.content.size
    for (let i = doc.content.childCount - 1; i >= 0; i--) {
      const child = doc.content.child(i)
      const childEnd = cursor
      cursor -= child.nodeSize
      if (cursor >= section.sectionTo) continue
      if (childEnd <= bodyStart) break

      const dom = view.nodeDOM(cursor)
      if (!(dom instanceof HTMLElement)) continue
      const r = dom.getBoundingClientRect()
      if (r.height > 0) {
        let bottom = r.bottom
        const nextSib = dom.nextElementSibling
        if (nextSib instanceof HTMLElement && nextSib.classList.contains('heading-fold-crinkle')) {
          const cr = nextSib.getBoundingClientRect()
          if (cr.bottom > bottom) bottom = cr.bottom
        }
        contentHeight = Math.max(0, bottom - crinkleZeroTop)
        sectionBottom = bottom
        break
      }
    }
  }

  // Secondary fallback: next sibling heading top, or estimated height for bottom-of-doc edge cases.
  if (contentHeight === 0 && section.sectionTo < doc.content.size) {
    const nextDom = view.nodeDOM(section.sectionTo)
    if (nextDom instanceof HTMLElement) {
      const nextTop = nextDom.getBoundingClientRect().top
      contentHeight = Math.max(0, nextTop - crinkleZeroTop)
      sectionBottom = nextTop
    }
  }
  if (contentHeight === 0 && headingRect.height > 0) {
    contentHeight = section.estimatedHeight
    sectionBottom = crinkleZeroTop + contentHeight
  }

  const scroller = findPadScroller(view)
  let headingAboveViewport = false
  let sectionFullyOffscreen = false
  let sectionAboveViewport = false
  let headingTopDelta = 0
  if (scroller && headingRect.height > 0) {
    const scrollerRect = scroller.getBoundingClientRect()
    headingTopDelta = headingRect.top - scrollerRect.top
    headingAboveViewport = headingTopDelta < -4 && sectionBottom > scrollerRect.top
    sectionAboveViewport = sectionBottom <= scrollerRect.top
    sectionFullyOffscreen = sectionAboveViewport || headingRect.top >= scrollerRect.bottom
  }

  return {
    section,
    contentHeight,
    headingAboveViewport,
    sectionFullyOffscreen,
    sectionAboveViewport,
    headingEl,
    scrollerEl: scroller,
    headingTopDelta
  }
}
