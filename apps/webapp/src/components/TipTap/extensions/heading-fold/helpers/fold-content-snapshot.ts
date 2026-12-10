import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'

import { computeSection, getTocId } from '../../shared'
import type { CapturedBlock, FoldContentSnapshot, FoldMetrics } from '../types'
import {
  computeMaxFoldWindow,
  estimateBlockHeight,
  estimateVisibleSectionHeight,
  findDirectChild,
  NESTED_CRINKLE_MARGIN_PX,
  pleatCountForHeight,
  restingHeightForPleats
} from './fold-metrics'

const MAX_CLONE_BLOCKS = 48
const MAX_MOUNTED_CLONE_ELEMENTS = 2400
const HEAVY_CODE_SPAN_THRESHOLD = 250

const STRIP_DESCENDANT_SEL = [
  '.ha-wrap',
  '.ha-group',
  '.ha-selection-comment-dock',
  '.heading-fold-crinkle',
  '.ProseMirror-widget',
  '.collaboration-cursor__caret',
  '.collaboration-cursor__label',
  '.collaboration-cursor__avatar',
  '.column-resize-handle',
  '.media-toolbar',
  '.hypermultimedia__resize-gripper',
  '.hm-loading-shell__overlay',
  '[role="status"]',
  '[aria-live]',
  'output'
].join(', ')

const SVG_URL_ATTRS = [
  'clip-path',
  'mask',
  'filter',
  'fill',
  'stroke',
  'marker-start',
  'marker-mid',
  'marker-end'
] as const

let svgNamespaceCounter = 0
let inertDoc: Document | null = null

// Per-view transient snapshot staging (populated right before fold dispatch, consumed in view.update;
// never stored inside immutable ProseMirror EditorState).
const stagedFoldSnapshots = new WeakMap<EditorView, Map<string, FoldContentSnapshot>>()

export function stageFoldContentSnapshot(
  view: EditorView,
  headingId: string,
  snapshot: FoldContentSnapshot
): void {
  let map = stagedFoldSnapshots.get(view)
  if (!map) {
    map = new Map()
    stagedFoldSnapshots.set(view, map)
  }
  map.set(headingId, snapshot)

  // Safety cleanup: if a caller cancels dispatch or chains without `.run()`, never leak detached DOM.
  queueMicrotask(() => {
    const current = stagedFoldSnapshots.get(view)
    if (current?.get(headingId) === snapshot) {
      current.delete(headingId)
    }
  })
}

export function consumeStagedSnapshot(
  view: EditorView,
  headingId: string
): FoldContentSnapshot | null {
  const map = stagedFoldSnapshots.get(view)
  if (!map) return null
  const snap = map.get(headingId) ?? null
  map.delete(headingId)
  return snap
}

/** Clones inside an inert HTMLDocument with no browsing context so iframes/media never start loading. */
function inertCopy(source: HTMLElement): HTMLElement {
  inertDoc ??= document.implementation.createHTMLDocument('')
  return inertDoc.importNode(source, true)
}

function safePosterUrl(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value, window.location.href)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

function collectDirectFacets(stackEl: HTMLElement): HTMLElement[] {
  const facets: HTMLElement[] = []
  for (let i = 0; i < stackEl.children.length; i++) {
    const pleat = stackEl.children[i]
    if (!(pleat instanceof HTMLElement) || !pleat.classList.contains('heading-fold-pleat')) {
      continue
    }
    for (let j = 0; j < pleat.children.length; j++) {
      const facet = pleat.children[j]
      if (facet instanceof HTMLElement && facet.classList.contains('heading-fold-facet')) {
        facets.push(facet)
      }
    }
  }
  return facets
}

export function hasDirectMountedFacetContent(stackEl: HTMLElement): boolean {
  return collectDirectFacets(stackEl).some((facet) =>
    Boolean(findDirectChild(facet, 'heading-fold-facet__content'))
  )
}

function collectScrollables(root: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  if (root.matches('pre, .tableWrapper')) out.push(root)
  for (const el of root.querySelectorAll<HTMLElement>('pre, .tableWrapper')) out.push(el)
  return out
}

/**
 * Namespaces internal `<svg>` IDs (`clipPath`, `marker`, `linearGradient`, etc.) inside a clone
 * so Mermaid arrowheads and fills stay intact during folding without colliding with live DOM IDs.
 */
function namespaceClonedSvgIds(svg: SVGElement): void {
  const prefix = `fold-svg-${++svgNamespaceCounter}-`
  const idMap = new Map<string, string>()

  const svgOwnId = svg.getAttribute('id')
  if (svgOwnId) {
    const nextId = `${prefix}${svgOwnId}`
    idMap.set(svgOwnId, nextId)
    svg.setAttribute('id', nextId)
  }

  for (const el of svg.querySelectorAll('[id]')) {
    const oldId = el.getAttribute('id')
    if (!oldId) continue
    const nextId = `${prefix}${oldId}`
    idMap.set(oldId, nextId)
    el.setAttribute('id', nextId)
  }
  if (idMap.size === 0) return

  const rewriteUrls = (val: string) =>
    val.replace(/url\(#([^)]+)\)/g, (m, ref: string) => {
      const mapped = idMap.get(ref)
      return mapped ? `url(#${mapped})` : m
    })

  for (const el of svg.querySelectorAll('*')) {
    for (const attr of SVG_URL_ATTRS) {
      const val = el.getAttribute(attr)
      if (!val || !val.includes('url(#')) continue
      const updated = rewriteUrls(val)
      if (updated !== val) el.setAttribute(attr, updated)
    }

    const inlineStyle = el.getAttribute('style')
    if (inlineStyle && inlineStyle.includes('url(#')) {
      const updated = rewriteUrls(inlineStyle)
      if (updated !== inlineStyle) el.setAttribute('style', updated)
    }

    for (const hrefAttr of ['href', 'xlink:href']) {
      const val = el.getAttribute(hrefAttr)
      if (val && val.startsWith('#')) {
        const mapped = idMap.get(val.slice(1))
        if (mapped) el.setAttribute(hrefAttr, `#${mapped}`)
      }
    }
  }
}

/**
 * Creates a completely inert, playback-free visual clone of one ProseMirror top-level block.
 * Reads live `source` media dimensions, checkbox states, and horizontal scroll offsets BEFORE
 * cloning so detached clones never lose visual state or collapse responsive embeds to 0px.
 */
function sanitizeClonedBlock(source: HTMLElement): {
  el: HTMLElement
  elCount: number
  scrollOffsets?: Array<{ index: number; left: number }>
} {
  const srcMedia = source.querySelectorAll<HTMLElement>('iframe, video, audio, canvas')
  const liveMediaHeights: number[] = []
  for (let i = 0; i < srcMedia.length; i++) {
    const rect = srcMedia[i].getBoundingClientRect()
    liveMediaHeights.push(rect.height > 0 ? Math.round(rect.height) : 0)
  }

  const srcCheckboxes = source.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  const liveChecked: boolean[] = []
  for (let i = 0; i < srcCheckboxes.length; i++) {
    liveChecked.push(srcCheckboxes[i].checked)
  }

  const srcScrollables = collectScrollables(source)
  let scrollOffsets: Array<{ index: number; left: number }> | undefined
  for (let i = 0; i < srcScrollables.length; i++) {
    const left = srcScrollables[i].scrollLeft
    if (left > 0) {
      scrollOffsets ??= []
      scrollOffsets.push({ index: i, left })
    }
  }

  const inertClone = inertCopy(source)
  inertClone.classList.remove('heading-fold-hidden')
  inertClone.removeAttribute('id')
  inertClone.removeAttribute('data-toc-id')
  inertClone.removeAttribute('contenteditable')

  if (liveChecked.length > 0) {
    const cloneCheckboxes = inertClone.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    for (let i = 0; i < Math.min(liveChecked.length, cloneCheckboxes.length); i++) {
      cloneCheckboxes[i].checked = liveChecked[i]
      cloneCheckboxes[i].defaultChecked = liveChecked[i]
    }
  }

  for (const el of inertClone.querySelectorAll(STRIP_DESCENDANT_SEL)) {
    el.remove()
  }

  const cloneMedia = inertClone.querySelectorAll<HTMLElement>('iframe, video, audio, canvas')
  for (let i = 0; i < cloneMedia.length; i++) {
    const media = cloneMedia[i]
    const tag = media.tagName.toLowerCase()
    const liveH = liveMediaHeights[i] || 0
    const heightAttr = media.getAttribute('height')
    const widthAttr = media.getAttribute('width')
    const h = liveH > 0 ? liveH : parseInt(heightAttr || '', 10) || (tag === 'audio' ? 48 : 180)
    const poster = tag === 'video' ? safePosterUrl(media.getAttribute('poster')) : null

    if (poster) {
      const img = inertClone.ownerDocument.createElement('img')
      img.src = poster
      img.alt = ''
      img.decoding = 'async'
      img.style.width = '100%'
      img.style.height = `${h}px`
      img.style.objectFit = 'cover'
      img.style.borderRadius = 'var(--radius-field)'
      media.replaceWith(img)
      continue
    }

    const placeholder = inertClone.ownerDocument.createElement('div')
    placeholder.className = 'heading-fold-media-stub'
    placeholder.style.height = `${tag === 'audio' ? 48 : h}px`
    if (widthAttr && !widthAttr.endsWith('%')) {
      placeholder.style.maxWidth = `${parseInt(widthAttr, 10)}px`
    }
    media.replaceWith(placeholder)
  }

  for (const svg of inertClone.querySelectorAll<SVGElement>('svg')) {
    namespaceClonedSvgIds(svg)
  }

  for (const el of inertClone.querySelectorAll('[id], [data-toc-id], [contenteditable], img')) {
    if (el.tagName === 'IMG') {
      ;(el as HTMLImageElement).decoding = 'async'
    }
    if (!el.closest('svg')) {
      el.removeAttribute('id')
    }
    el.removeAttribute('data-toc-id')
    el.removeAttribute('contenteditable')
  }

  // Adopt sanitized, media-free clone back into the active document for mounting.
  const el = inertClone.ownerDocument === document ? inertClone : document.adoptNode(inertClone)
  const elCount = 1 + el.getElementsByTagName('*').length
  return { el, elCount, scrollOffsets }
}

/** Builds the resting empty paper pleats (zero cloned content DOM at rest). */
export function buildRestingPleats(stackEl: HTMLElement, pleatCount: number): void {
  const frag = document.createDocumentFragment()
  for (let i = 0; i < pleatCount; i++) {
    const pleat = document.createElement('div')
    pleat.className = 'heading-fold-pleat'

    const back = document.createElement('div')
    back.className = 'heading-fold-facet heading-fold-facet--back'
    const backShade = document.createElement('div')
    backShade.className = 'heading-fold-facet__shade'
    back.appendChild(backShade)

    const front = document.createElement('div')
    front.className = 'heading-fold-facet heading-fold-facet--front'
    const frontShade = document.createElement('div')
    frontShade.className = 'heading-fold-facet__shade'
    front.appendChild(frontShade)

    pleat.appendChild(back)
    pleat.appendChild(front)
    frag.appendChild(pleat)
  }
  stackEl.replaceChildren(frag)
}

/**
 * Builds an inert, isolated 2D paper-strip replica for a nested folded child heading inside a
 * parent fold. Uses its own `.heading-fold-nested-stub__*` class namespace (never `.heading-fold-pleat`
 * or `.heading-fold-facet`) so parent rAF kinematics and `[data-fold-live]` CSS can never hijack it.
 */
function buildNestedFoldStub(heightPx: number, pleatCount: number): HTMLElement {
  const clampedPleats = Math.min(4, Math.max(2, pleatCount))
  const stub = document.createElement('div')
  stub.className = 'heading-fold-nested-stub'
  stub.dataset.stubPleats = String(clampedPleats)
  stub.setAttribute('aria-hidden', 'true')
  stub.style.height = `${Math.max(32, Math.round(heightPx))}px`

  const paper = document.createElement('div')
  paper.className = 'heading-fold-nested-stub__paper'
  for (let i = 0; i < clampedPleats; i++) {
    const pleat = document.createElement('div')
    pleat.className = 'heading-fold-nested-stub__pleat'
    const back = document.createElement('div')
    back.className = 'heading-fold-nested-stub__back'
    const front = document.createElement('div')
    front.className = 'heading-fold-nested-stub__front'
    pleat.appendChild(back)
    pleat.appendChild(front)
    paper.appendChild(pleat)
  }
  stub.appendChild(paper)
  return stub
}

interface VisibleBodyItem {
  pos: number
  node: PMNode
  nestedFolded?: { headingId: string }
}

/** Collects visible top-level ProseMirror items belonging to a section, respecting nested folds. */
function collectVisibleBodyItems(
  doc: PMNode,
  headingId: string,
  nestedFoldedIds: ReadonlySet<string>,
  maxBlocks: number
): { headingPos: number; items: VisibleBodyItem[]; truncated: boolean } | null {
  let offset = 0
  const count = doc.content.childCount

  for (let i = 0; i < count; i++) {
    const child = doc.content.child(i)
    const pos = offset
    offset += child.nodeSize
    if (child.type.name !== 'heading' || getTocId(child.attrs) !== headingId) {
      continue
    }

    const level = child.attrs.level as number
    const items: VisibleBodyItem[] = []
    let nestedSkipUntil = -1
    let truncated = false

    for (let j = i + 1; j < count; j++) {
      const next = doc.content.child(j)
      const nextPos = offset
      offset += next.nodeSize

      if (next.type.name === 'heading' && (next.attrs.level as number) <= level) break
      if (nextPos < nestedSkipUntil) continue

      if (items.length >= maxBlocks) {
        truncated = true
        break
      }

      let nestedFolded: { headingId: string } | undefined
      if (next.type.name === 'heading') {
        const childId = getTocId(next.attrs)
        if (childId && childId !== headingId && nestedFoldedIds.has(childId)) {
          const nested = computeSection(doc, nextPos, next.attrs.level as number, j)
          nestedSkipUntil = nested.to
          // Match buildFoldDecorations: omit phantom stubs for empty folded headings.
          if (nested.to > nextPos + next.nodeSize) {
            nestedFolded = { headingId: childId }
          }
        }
      }

      items.push({ pos: nextPos, node: next, nestedFolded })
    }

    return { headingPos: pos, items, truncated }
  }

  return null
}

/**
 * Captures the live visible content slice BEFORE folding hides it.
 * Reads live layout geometry once so Frame 0 of the fold matches the real page to 0px,
 * and records exact `[yTop, yBottom]` per block for O(1) per-facet slicing.
 */
export function captureFoldContentSnapshot(
  view: EditorView,
  headingId: string,
  actualContentHeight: number,
  nestedFoldedIds: ReadonlySet<string>
): FoldContentSnapshot | null {
  const info = collectVisibleBodyItems(view.state.doc, headingId, nestedFoldedIds, MAX_CLONE_BLOCKS)
  if (!info || info.items.length === 0) return null

  const headingDom = view.nodeDOM(info.headingPos)
  const headingEl = headingDom instanceof HTMLElement ? headingDom : null
  if (!headingEl) return null

  const headingRect = headingEl.getBoundingClientRect()
  if (headingRect.height === 0 && actualContentHeight === 0) return null

  const headingMarginBottom = parseFloat(getComputedStyle(headingEl).marginBottom) || 0
  const crinkleZeroTop = headingRect.bottom + headingMarginBottom
  const maxWindow = computeMaxFoldWindow(view, headingEl)

  const blocks: CapturedBlock[] = []
  let topGap = 0
  let lastBottom = crinkleZeroTop
  let clipped = info.truncated

  for (let i = 0; i < info.items.length; i++) {
    const item = info.items[i]
    const dom = view.nodeDOM(item.pos)
    if (!(dom instanceof HTMLElement)) continue
    const r = dom.getBoundingClientRect()

    if (blocks.length === 0) {
      topGap = Math.max(0, Math.round(r.top - crinkleZeroTop))
    }

    if (blocks.length > 0 && r.top > crinkleZeroTop + maxWindow + 24) {
      clipped = true
      break
    }

    const { el, elCount, scrollOffsets } = sanitizeClonedBlock(dom)
    blocks.push({
      el,
      yTop: r.top - crinkleZeroTop,
      yBottom: r.bottom - crinkleZeroTop,
      elCount,
      scrollOffsets
    })
    lastBottom = Math.max(lastBottom, r.bottom)

    if (item.nestedFolded) {
      const sibling = dom.nextElementSibling
      if (sibling instanceof HTMLElement && sibling.classList.contains('heading-fold-crinkle')) {
        const cr = sibling.getBoundingClientRect()
        if (cr.height > 0 && cr.top <= crinkleZeroTop + maxWindow + 24) {
          const nestedPleats = parseInt(sibling.dataset.pleats || '2', 10) || 2
          const stub = buildNestedFoldStub(cr.height, nestedPleats)
          blocks.push({
            el: stub,
            yTop: cr.top - crinkleZeroTop,
            yBottom: cr.bottom - crinkleZeroTop,
            elCount: 2 + nestedPleats * 3
          })
          lastBottom = Math.max(lastBottom, cr.bottom)
        }
      }
    }
  }

  if (blocks.length === 0) return null

  const measuredSpan = Math.max(actualContentHeight, Math.round(lastBottom - crinkleZeroTop))
  const openHeight = Math.round(Math.min(measuredSpan, maxWindow))
  if (measuredSpan > maxWindow) clipped = true

  return { blocks, topGap, openHeight, clipped }
}

/**
 * Captures the section's content slice while currently folded (`display: none`) for UNFOLD.
 * Uses a single-batch DocumentFragment probe inside the crinkle (1-2 layouts total, zero double-cloning,
 * exact zero-height sibling raw-top check, zero mutations on live PM nodes).
 */
export function captureUnfoldContentSnapshot(
  view: EditorView,
  headingId: string,
  crinkleEl: HTMLElement,
  nestedFoldedIds: ReadonlySet<string>,
  fallbackHeight: number,
  knownTopGap?: number,
  foldMetrics?: ReadonlyMap<string, FoldMetrics>
): FoldContentSnapshot | null {
  const info = collectVisibleBodyItems(view.state.doc, headingId, nestedFoldedIds, MAX_CLONE_BLOCKS)
  if (!info || info.items.length === 0) return null

  const headingDom = view.nodeDOM(info.headingPos)
  const headingEl = headingDom instanceof HTMLElement ? headingDom : null
  const maxWindow = computeMaxFoldWindow(view, headingEl)

  const sanitizedPool: Array<{
    el: HTMLElement
    elCount: number
    scrollOffsets?: Array<{ index: number; left: number }>
  }> = []
  let estTotal = 0
  let itemCursor = 0
  const initialTarget = maxWindow * 1.35 + 80

  const appendEstimatedBatch = (targetPx: number) => {
    while (itemCursor < info.items.length && (sanitizedPool.length === 0 || estTotal < targetPx)) {
      const item = info.items[itemCursor++]
      const dom = view.nodeDOM(item.pos)
      if (!(dom instanceof HTMLElement)) continue
      sanitizedPool.push(sanitizeClonedBlock(dom))
      estTotal += estimateBlockHeight(item.node)

      if (item.nestedFolded) {
        const childId = item.nestedFolded.headingId
        const childH =
          foldMetrics?.get(childId)?.height ??
          estimateVisibleSectionHeight(view.state.doc, childId, nestedFoldedIds)
        const childPleats = pleatCountForHeight(childH)
        const childRestH = restingHeightForPleats(childPleats)
        sanitizedPool.push({
          el: buildNestedFoldStub(childRestH, childPleats),
          elCount: 2 + childPleats * 3
        })
        estTotal += childRestH + NESTED_CRINKLE_MARGIN_PX
      }
    }
  }

  appendEstimatedBatch(initialTarget)
  if (sanitizedPool.length === 0) return null

  const probe = document.createElement('div')
  probe.className = 'heading-fold-facet__inner heading-fold-measure-probe'
  probe.setAttribute('aria-hidden', 'true')

  const mountPoolRange = (fromIdx: number) => {
    const frag = document.createDocumentFragment()
    for (let i = fromIdx; i < sanitizedPool.length; i++) {
      frag.appendChild(sanitizedPool[i].el)
    }
    probe.appendChild(frag)
  }

  mountPoolRange(0)

  let topGap = knownTopGap
  let dummySibling: HTMLElement | null = null
  if (topGap === undefined) {
    probe.classList.add('heading-fold-measure-probe--raw-top')
    dummySibling = document.createElement('div')
    dummySibling.setAttribute('aria-hidden', 'true')
    dummySibling.style.cssText = 'height:0;margin:0;padding:0;'
    probe.insertBefore(dummySibling, probe.firstChild)
  }

  crinkleEl.appendChild(probe)

  if (topGap === undefined) {
    const firstChild = dummySibling?.nextElementSibling as HTMLElement | null
    const headingMarginBottom = headingEl
      ? parseFloat(getComputedStyle(headingEl).marginBottom) || 0
      : 0
    if (firstChild) {
      const firstMarginTop = parseFloat(getComputedStyle(firstChild).marginTop) || 0
      topGap = Math.max(0, Math.round(firstMarginTop - headingMarginBottom))
    } else {
      topGap = 12
    }
    dummySibling?.remove()
    probe.classList.remove('heading-fold-measure-probe--raw-top')
  }

  probe.style.paddingTop = `${topGap}px`

  // Batched measurement pass (at most 1 retry if estimate undershot `maxWindow`).
  let measuredHeight = Math.round(probe.scrollHeight)
  if (measuredHeight > 0 && measuredHeight < maxWindow + 24 && itemCursor < info.items.length) {
    const prevLen = sanitizedPool.length
    appendEstimatedBatch(estTotal + (maxWindow - measuredHeight) * 1.4 + 120)
    if (sanitizedPool.length > prevLen) {
      mountPoolRange(prevLen)
      measuredHeight = Math.round(probe.scrollHeight)
    }
  }

  const probeTop = probe.getBoundingClientRect().top
  const blocks: CapturedBlock[] = []
  let clippedByWindow = info.truncated || itemCursor < info.items.length
  let realLastBottom = 0

  for (let i = 0; i < sanitizedPool.length; i++) {
    const entry = sanitizedPool[i]
    const r = entry.el.getBoundingClientRect()
    const yTop = r.height > 0 || measuredHeight > 0 ? r.top - probeTop : blocks.length * 28 + topGap
    const yBottom = r.height > 0 ? r.bottom - probeTop : yTop + 24

    if (blocks.length > 0 && yTop > maxWindow + 24) {
      clippedByWindow = true
      break
    }

    blocks.push({
      el: entry.el,
      yTop,
      yBottom,
      elCount: entry.elCount,
      scrollOffsets: entry.scrollOffsets
    })
    if (r.height > 0) realLastBottom = Math.max(realLastBottom, r.bottom - probeTop)
  }

  probe.remove()
  for (const b of blocks) b.el.remove()

  // Prefer border-box `realLastBottom` over `probe.scrollHeight` (BFC scrollHeight includes the last
  // child's margin-bottom, e.g. +10px on a nested stub or +32px on <hr>, which live DOM collapses).
  const rawHeight =
    realLastBottom > 0
      ? Math.round(realLastBottom)
      : measuredHeight > 0
        ? measuredHeight
        : fallbackHeight
  const openHeight = Math.round(Math.min(rawHeight, maxWindow))
  const clipped = clippedByWindow || rawHeight > maxWindow

  return { blocks, topGap, openHeight, clipped }
}

function applyScrollOffsets(
  el: HTMLElement,
  scrollOffsets: Array<{ index: number; left: number }> | undefined
): void {
  if (!scrollOffsets || scrollOffsets.length === 0) return
  const targets = collectScrollables(el)
  for (const { index, left } of scrollOffsets) {
    const t = targets[index]
    if (t) t.scrollLeft = left
  }
}

/**
 * Mounts ONLY the sanitized blocks overlapping each facet's `[k*S, (k+1)*S]` vertical slice
 * using move-on-last-use (slashing DOM clones by ~6x vs full-slice cloning) and clipped
 * `W x S` opacity containers (protecting Retina/Safari GPU VRAM).
 */
export function mountContentIntoPleats(
  stackEl: HTMLElement,
  pleatCount: number,
  openHeight: number,
  snapshot: FoldContentSnapshot
): void {
  const facetCount = pleatCount * 2
  const sliceHeight = openHeight / facetCount
  const facets = collectDirectFacets(stackEl)
  const { blocks } = snapshot
  if (facets.length === 0 || blocks.length === 0) return

  const ranges: Array<{ start: number; end: number }> = new Array(facets.length)
  const blockOverlapCount = new Int16Array(blocks.length)
  const blockLastFacet = new Int16Array(blocks.length).fill(-1)

  for (let k = 0; k < facets.length; k++) {
    const sliceStart = k * sliceHeight
    const sliceEnd = (k + 1) * sliceHeight
    let start = -1
    let end = -1

    for (let b = 0; b < blocks.length; b++) {
      const blk = blocks[b]
      if (blk.yBottom + 2 >= sliceStart && blk.yTop - 2 <= sliceEnd) {
        if (start === -1) start = b
        end = b
        blockOverlapCount[b]++
        blockLastFacet[b] = k
      }
    }
    ranges[k] = { start, end }
  }

  let totalMountedEls = 0
  for (let b = 0; b < blocks.length; b++) {
    const count = blockOverlapCount[b]
    if (count === 0) continue
    const blk = blocks[b]
    if (count >= 3 && blk.elCount > HEAVY_CODE_SPAN_THRESHOLD) {
      const code = blk.el.tagName === 'PRE' ? blk.el.querySelector('code') : null
      if (code) {
        code.replaceChildren(document.createTextNode(code.textContent ?? ''))
        blk.elCount = 2
      }
    }
    totalMountedEls += blk.elCount * count
  }

  // Over hard DOM element cap (e.g., giant 100-row table): gracefully fold empty paper for <8ms Frame 0.
  if (totalMountedEls > MAX_MOUNTED_CLONE_ELEMENTS) return

  const scrollQueue: Array<{ el: HTMLElement; offsets: Array<{ index: number; left: number }> }> =
    []

  for (let k = 0; k < facets.length; k++) {
    const facet = facets[k]
    findDirectChild(facet, 'heading-fold-facet__content')?.remove()

    const { start, end } = ranges[k]
    if (start === -1) continue

    const sliceStart = k * sliceHeight
    const firstBlock = blocks[start]

    const contentEl = document.createElement('div')
    contentEl.className = 'heading-fold-facet__content'
    contentEl.setAttribute('aria-hidden', 'true')
    contentEl.inert = true

    const innerEl = document.createElement('div')
    innerEl.className = 'heading-fold-facet__inner'
    innerEl.style.transform = `translateY(${(firstBlock.yTop - sliceStart).toFixed(2)}px)`

    const frag = document.createDocumentFragment()
    for (let b = start; b <= end; b++) {
      const blk = blocks[b]
      const isLastUse = blockLastFacet[b] === k
      const node = isLastUse ? blk.el : (blk.el.cloneNode(true) as HTMLElement)
      if (!isLastUse) {
        for (const svg of node.querySelectorAll<SVGElement>('svg')) {
          namespaceClonedSvgIds(svg)
        }
      }
      if (blk.scrollOffsets) {
        scrollQueue.push({ el: node, offsets: blk.scrollOffsets })
      }
      frag.appendChild(node)
    }

    innerEl.appendChild(frag)
    contentEl.appendChild(innerEl)

    // Insert BEFORE `.heading-fold-facet__shade` so paper lighting & multiply shadows fall ON TOP of ink.
    const shade = findDirectChild(facet, 'heading-fold-facet__shade')
    facet.insertBefore(contentEl, shade)
  }

  for (const item of scrollQueue) {
    applyScrollOffsets(item.el, item.offsets)
  }
}
