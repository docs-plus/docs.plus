export type BreadcrumbTextItem = {
  text: string
}

export type SolveSmartBreadcrumbOptions = {
  minLeafPx?: number
  maxCrumbPx?: number
  isCoarsePointer?: boolean
  measureText?: (text: string, bold: boolean) => number
}

export type SolvedBreadcrumb<T extends BreadcrumbTextItem> = {
  hidden: T[]
  visible: T[]
}

const SEP_W = 14
const CRUMB_PAD = 10

let measureCtx: CanvasRenderingContext2D | null | undefined

/**
 * Estimates rendered horizontal pixel width of a breadcrumb label.
 * Uses a cached offscreen Canvas 2D context in browsers and a deterministic
 * character-width fallback in SSR / headless unit tests.
 */
export function measureCrumbText(text: string, bold = false): number {
  if (typeof document !== 'undefined') {
    try {
      if (measureCtx === undefined) {
        measureCtx = document.createElement('canvas').getContext('2d')
      }
      if (measureCtx) {
        const fontSize = bold ? 14 : 12
        measureCtx.font = `${bold ? 600 : 400} ${fontSize}px Helvetica, Arial, sans-serif`
        return Math.ceil(measureCtx.measureText(text).width)
      }
    } catch {
      // Fall through to character-width estimate in non-canvas environments.
    }
  }
  return Math.ceil(text.length * (bold ? 7.6 : 6.8))
}

/**
 * Smart leaf-first responsive breadcrumb solver (mirrors `headingSlugTrail.ts`:
 * `fullPath[0]` is the document title, `fullPath[length - 1]` is the active leaf).
 *
 * Pass A keeps the entire trail when every ancestor + full leaf fit cleanly.
 * Pass B protects the full leaf first, then packs closest ancestors right-to-left,
 * folding earliest ancestors from the left into a clickable `···` menu.
 */
export function solveSmartBreadcrumb<T extends BreadcrumbTextItem>(
  fullPath: readonly T[],
  availPx: number,
  options: SolveSmartBreadcrumbOptions = {}
): SolvedBreadcrumb<T> {
  if (fullPath.length <= 1) {
    return { hidden: [], visible: [...fullPath] }
  }

  const {
    minLeafPx = 144,
    maxCrumbPx = 180,
    isCoarsePointer = false,
    measureText = measureCrumbText
  } = options

  const overflowW = (isCoarsePointer ? 28 : 24) + SEP_W
  const leaf = fullPath[fullPath.length - 1]
  const leafNatural = measureText(leaf.text, true) + CRUMB_PAD
  const leafProtected = Math.min(leafNatural, Math.max(minLeafPx, availPx - overflowW))
  const ancestors = fullPath.slice(0, -1)

  // Pass A: keep all crumbs with zero folding only when every ancestor + full leaf fit cleanly.
  const ancestorsNaturalTotal = ancestors.reduce(
    (sum, item) => sum + Math.min(measureText(item.text, false) + CRUMB_PAD, maxCrumbPx),
    0
  )
  const totalSeparators = ancestors.length * SEP_W
  if (ancestorsNaturalTotal + totalSeparators + leafNatural <= availPx) {
    return { hidden: [], visible: [...fullPath] }
  }

  // Pass B: fold earliest ancestors from the left into `···` so the leaf stays intact.
  let remaining = availPx - overflowW - leafProtected
  const kept: T[] = []
  for (let i = ancestors.length - 1; i >= 1; i -= 1) {
    const ancestor = ancestors[i]
    const crumbWidth = Math.min(measureText(ancestor.text, false) + CRUMB_PAD, maxCrumbPx)
    if (remaining >= crumbWidth + SEP_W) {
      kept.unshift(ancestor)
      remaining -= crumbWidth + SEP_W
    } else {
      break
    }
  }

  const hiddenCount = ancestors.length - kept.length
  return {
    hidden: ancestors.slice(0, hiddenCount),
    visible: [...kept, leaf]
  }
}
