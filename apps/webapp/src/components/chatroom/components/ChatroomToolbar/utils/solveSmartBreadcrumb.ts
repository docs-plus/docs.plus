export type BreadcrumbTextItem = {
  text: string
}

export type BreadcrumbFontMetrics = {
  fontSizePx: number
  fontFamily: string
  letterSpacingPx?: number
}

export type SolveSmartBreadcrumbOptions = {
  minLeafPx?: number
  minAncestorPx?: number
  crumbPadPx?: number
  separatorPx?: number
  minSingleFoldSavingsPx?: number
  isCoarsePointer?: boolean
  measureText?: (text: string, bold: boolean) => number
}

export type SolvedBreadcrumbCrumb<T extends BreadcrumbTextItem> = {
  item: T
  maxWidthPx?: number
  truncated: boolean
}

export type SolvedBreadcrumb<T extends BreadcrumbTextItem> = {
  hidden: T[]
  visible: SolvedBreadcrumbCrumb<T>[]
}

const CHEVRON_PX = 14
const CRUMB_PAD_PX = 12 // `px-1.5` (6px per side)
const OVERFLOW_BTN_FINE_PX = 28 // `size-7`
const OVERFLOW_BTN_COARSE_PX = 36 // `pointer-coarse:size-9`
const MIN_ANCESTOR_PX = 80
const MIN_LEAF_PX = 144
const MIN_SINGLE_FOLD_SAVINGS_PX = 16

const DEFAULT_FONT_SIZE_PX = 14
const DEFAULT_FONT_FAMILY = 'Helvetica, Arial, sans-serif'
const CANVAS_HINTING_CUSHION_PX = 2
const MEASURE_CACHE_LIMIT = 500

let measureCtx: CanvasRenderingContext2D | null | undefined
const measureCache = new Map<string, number>()

function getCanvasContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (measureCtx !== undefined) return measureCtx
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
    measureCtx = null
    return null
  }
  try {
    measureCtx = document.createElement('canvas').getContext('2d')
  } catch {
    measureCtx = null
  }
  return measureCtx
}

/** Cached text width measurer for the container's computed font (Canvas 2D + SSR fallback). */
export function createCrumbTextMeasurer(
  font?: BreadcrumbFontMetrics
): (text: string, bold?: boolean) => number {
  const fontSizePx = font?.fontSizePx || DEFAULT_FONT_SIZE_PX
  const fontFamily = font?.fontFamily?.trim() || DEFAULT_FONT_FAMILY
  const letterSpacingPx = font?.letterSpacingPx || 0

  return (text: string, bold = false): number => {
    if (!text) return 0
    const weight = bold ? 600 : 400
    const cacheKey = `${weight}|${fontSizePx}|${letterSpacingPx}|${fontFamily}\0${text}`
    const cached = measureCache.get(cacheKey)
    if (cached !== undefined) return cached

    const tracking = letterSpacingPx !== 0 ? Math.max(0, text.length - 1) * letterSpacingPx : 0
    const ctx = getCanvasContext()
    let width: number
    if (ctx) {
      ctx.font = `${weight} ${fontSizePx}px ${fontFamily}`
      width =
        Math.max(0, Math.ceil(ctx.measureText(text).width + tracking)) + CANVAS_HINTING_CUSHION_PX
    } else {
      const perChar = (bold ? 7.6 : 7.2) * (fontSizePx / DEFAULT_FONT_SIZE_PX)
      width = Math.max(0, Math.ceil(text.length * perChar + tracking))
    }

    if (measureCache.size >= MEASURE_CACHE_LIMIT) measureCache.clear()
    measureCache.set(cacheKey, width)
    return width
  }
}

const defaultMeasureText = createCrumbTextMeasurer()

/** Water-filling allocation: locks short items naturally and splits the remainder right-to-left. */
function allocateWaterFill(naturals: readonly number[], budget: number): number[] {
  const n = naturals.length
  if (n === 0) return []
  const safeBudget = Math.max(0, Math.floor(budget))
  if (naturals.reduce((sum, w) => sum + w, 0) <= safeBudget) return [...naturals]

  const alloc = new Array<number>(n).fill(0)
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => naturals[a] - naturals[b] || a - b
  )

  let remaining = safeBudget
  for (let p = 0; p < n; p += 1) {
    const remainingCount = n - p
    const share = Math.floor(remaining / remainingCount)
    const idx = order[p]

    if (naturals[idx] <= share) {
      alloc[idx] = naturals[idx]
      remaining -= naturals[idx]
      continue
    }

    const extra = remaining - share * remainingCount
    const unlocked = order.slice(p).sort((a, b) => b - a)
    for (let q = 0; q < unlocked.length; q += 1) {
      alloc[unlocked[q]] = share + (q < extra ? 1 : 0)
    }
    break
  }

  return alloc
}

function chooseFoldCount(
  m: number,
  safeAvailPx: number,
  singleFoldWorthwhile: boolean,
  minTotalFor: (k: number) => number
): number {
  const k0MinTotal = minTotalFor(0)
  if (k0MinTotal <= safeAvailPx) return 0
  // Avoid hiding a lone short root when folding saves less than `minSingleFoldSavingsPx`.
  if (!singleFoldWorthwhile && (m === 1 || safeAvailPx >= minTotalFor(1))) return 0

  for (let k = 1; k <= m; k += 1) {
    if (k === 1 && !singleFoldWorthwhile) continue
    if (minTotalFor(k) <= safeAvailPx) return k
  }

  return minTotalFor(m) < k0MinTotal ? m : 0
}

function allocateVisibleWidths(
  visAncNaturals: readonly number[],
  visRootFloor: number | undefined,
  leafNat: number,
  leafFloor: number,
  contentBudget: number,
  leafBias: number
): { ancWidths: number[]; leafWidth: number } {
  const safeBudget = Math.max(0, Math.floor(contentBudget))
  const totalNatural = visAncNaturals.reduce((sum, w) => sum + w, 0) + leafNat
  if (totalNatural <= safeBudget) {
    return { ancWidths: [...visAncNaturals], leafWidth: leafNat }
  }
  if (visAncNaturals.length === 0) {
    return { ancWidths: [], leafWidth: Math.min(leafNat, safeBudget) }
  }

  if (
    visAncNaturals.length === 1 &&
    visRootFloor !== undefined &&
    safeBudget < visRootFloor + leafFloor
  ) {
    if (safeBudget >= visRootFloor + Math.min(leafNat, 60)) {
      return { ancWidths: [visRootFloor], leafWidth: Math.min(leafNat, safeBudget - visRootFloor) }
    }
    const [ancWidth, leafWidth] = allocateWaterFill([visAncNaturals[0], leafNat], safeBudget)
    return { ancWidths: [ancWidth], leafWidth }
  }

  const leafHeadStart = Math.min(leafNat, leafBias, safeBudget)
  const water = allocateWaterFill(
    [...visAncNaturals, leafNat - leafHeadStart],
    safeBudget - leafHeadStart
  )
  return {
    ancWidths: water.slice(0, visAncNaturals.length),
    leafWidth: leafHeadStart + water[visAncNaturals.length]
  }
}

/**
 * Trim-before-fold responsive breadcrumb solver (`fullPath[0]` = document root,
 * `fullPath[length - 1]` = active leaf). Shows the full path when wide, trims long
 * crumbs via shifted water-filling down to a readable floor, then folds leftmost
 * ancestors into `···`.
 */
export function solveSmartBreadcrumb<T extends BreadcrumbTextItem>(
  fullPath: readonly T[],
  availPx: number,
  options: SolveSmartBreadcrumbOptions = {}
): SolvedBreadcrumb<T> {
  if (fullPath.length === 0) return { hidden: [], visible: [] }

  const {
    minLeafPx = MIN_LEAF_PX,
    minAncestorPx = MIN_ANCESTOR_PX,
    crumbPadPx = CRUMB_PAD_PX,
    separatorPx = CHEVRON_PX,
    minSingleFoldSavingsPx = MIN_SINGLE_FOLD_SAVINGS_PX,
    isCoarsePointer = false,
    measureText = defaultMeasureText
  } = options

  const safeAvailPx = Number.isFinite(availPx) ? Math.max(0, Math.floor(availPx)) : 0
  const leaf = fullPath[fullPath.length - 1]
  const leafNat = Math.max(0, Math.ceil(measureText(leaf.text, true))) + crumbPadPx

  if (fullPath.length === 1) {
    const truncated = leafNat > safeAvailPx
    return {
      hidden: [],
      visible: [{ item: leaf, maxWidthPx: truncated ? safeAvailPx : undefined, truncated }]
    }
  }

  const ancestors = fullPath.slice(0, -1)
  const m = ancestors.length
  const ancNats = ancestors.map(
    (item) => Math.max(0, Math.ceil(measureText(item.text, false))) + crumbPadPx
  )

  const minAnc = Math.min(minAncestorPx, minLeafPx)
  const ancFloors = ancNats.map((w) => Math.min(w, minAnc))
  const leafFloor = Math.min(leafNat, minLeafPx)
  const leafBias = Math.max(0, minLeafPx - minAnc)

  const overflowBtnPx = isCoarsePointer ? OVERFLOW_BTN_COARSE_PX : OVERFLOW_BTN_FINE_PX
  const overflowUnitPx = overflowBtnPx + separatorPx
  const overheadFor = (k: number) => (k > 0 ? overflowUnitPx : 0) + (m - k) * separatorPx
  const minTotalFor = (k: number) => {
    let sum = overheadFor(k) + leafFloor
    for (let i = k; i < m; i += 1) sum += ancFloors[i]
    return sum
  }

  const singleFoldWorthwhile = ancFloors[0] - overflowBtnPx >= minSingleFoldSavingsPx
  const foldCount = chooseFoldCount(m, safeAvailPx, singleFoldWorthwhile, minTotalFor)

  const hidden = ancestors.slice(0, foldCount)
  const visibleAncestors = ancestors.slice(foldCount)
  const visAncNats = ancNats.slice(foldCount)
  const contentBudget = Math.max(0, safeAvailPx - overheadFor(foldCount))

  const { ancWidths, leafWidth } = allocateVisibleWidths(
    visAncNats,
    ancFloors[foldCount],
    leafNat,
    leafFloor,
    contentBudget,
    leafBias
  )

  const visible: SolvedBreadcrumbCrumb<T>[] = visibleAncestors.map((item, i) => {
    const truncated = ancWidths[i] < visAncNats[i]
    return { item, maxWidthPx: truncated ? ancWidths[i] : undefined, truncated }
  })

  const leafTruncated = leafWidth < leafNat
  visible.push({
    item: leaf,
    maxWidthPx: leafTruncated ? leafWidth : undefined,
    truncated: leafTruncated
  })

  return { hidden, visible }
}
