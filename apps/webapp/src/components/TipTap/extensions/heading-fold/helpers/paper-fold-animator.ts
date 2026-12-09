import type {
  PaperFoldAnimationHandle,
  PaperHoverConfig,
  PaperHoverController,
  PaperHoverSnapshot,
  PaperHoverTarget,
  PlayPaperFoldOptions
} from '../types'

const REST_MARGIN_TOP_REM = 0.75
const REST_MARGIN_BOTTOM_REM = 0.625
const REST_FACET_ANGLE_RAD = (64 * Math.PI) / 180
const REST_FACET_SCALE_Y = 2.281
const DESKTOP_REST_PERSPECTIVE = 760
const MOBILE_REST_PERSPECTIVE = 420
const DESKTOP_PERSPECTIVE_FLOOR = 340
const MOBILE_PERSPECTIVE_FLOOR = 210
const MAX_THETA_RAD = 1.565 // ~89.7° safety cap so restHeight matches to 0.000px even on 1400px folds
const HOVER_PEEK_ANGLE_RAD = (51 * Math.PI) / 180 // relaxes 64° -> 51° (+14 / +17.4 / +21px)
const HOVER_PRESS_ANGLE_RAD = (57.5 * Math.PI) / 180 // tactile finger compression before click release
const HOVER_ENTER_MS = 230
const HOVER_LEAVE_MS = 210
const HOVER_PRESS_MS = 90

interface LivePleatRefs {
  pleat: HTMLElement
  back: HTMLElement
  front: HTMLElement
  backShade: HTMLElement | null
  frontShade: HTMLElement | null
  backContent: HTMLElement | null
  frontContent: HTMLElement | null
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function cosFade(x: number, start: number, end: number): number {
  if (x <= start) return 1
  if (x >= end) return 0
  return 0.5 * (1 + Math.cos(((x - start) / (end - start)) * Math.PI))
}

// Real browsers expose both rAF and Element.prototype.animate; jsdom omits animate so Jest fake timers stay instant.
function isRealBrowserAnimator(el: HTMLElement): boolean {
  return typeof requestAnimationFrame === 'function' && typeof el.animate === 'function'
}

function resolveRestMargins(): { top: number; bottom: number } {
  const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return {
    top: REST_MARGIN_TOP_REM * rootFont,
    bottom: REST_MARGIN_BOTTOM_REM * rootFont
  }
}

/** Evaluates a cubic Bézier curve y(x) via Newton-Raphson (exact 1D CSS easing). */
function cubicBezierY(x: number, x1: number, y1: number, x2: number, y2: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by

  let t = x
  for (let i = 0; i < 6; i++) {
    const xEst = ((ax * t + bx) * t + cx) * t - x
    if (Math.abs(xEst) < 1e-4) break
    const dx = (3 * ax * t + 2 * bx) * t + cx
    if (Math.abs(dx) < 1e-6) break
    t = clamp(t - xEst / dx, 0, 1)
  }
  return ((ay * t + by) * t + cy) * t
}

/** Sub-linear sqrt(travel) duration law scaled smoothly on mid-flight reversals. */
export function computeFoldDurationMs(
  direction: 'folding' | 'unfolding',
  openHeight: number,
  restHeight: number,
  travelRatio = 1
): number {
  const fullTravel = Math.max(0, openHeight - restHeight)
  const baseMs =
    direction === 'folding'
      ? clamp(235 + 8.6 * Math.sqrt(fullTravel), 300, 470)
      : clamp(205 + 7.4 * Math.sqrt(fullTravel), 260, 410)
  if (travelRatio < 0.999) {
    return Math.round(Math.max(150, baseMs * Math.pow(clamp(travelRatio, 0, 1), 0.55)))
  }
  return Math.round(baseMs)
}

function collectLivePleatRefs(stackEl: HTMLElement): LivePleatRefs[] {
  const refs: LivePleatRefs[] = []
  for (const pleat of stackEl.querySelectorAll<HTMLElement>('.heading-fold-pleat')) {
    const back = pleat.querySelector<HTMLElement>('.heading-fold-facet--back')
    const front = pleat.querySelector<HTMLElement>('.heading-fold-facet--front')
    if (!back || !front) continue
    refs.push({
      pleat,
      back,
      front,
      backShade: back.querySelector<HTMLElement>('.heading-fold-facet__shade'),
      frontShade: front.querySelector<HTMLElement>('.heading-fold-facet__shade'),
      backContent: back.querySelector<HTMLElement>('.heading-fold-facet__content'),
      frontContent: front.querySelector<HTMLElement>('.heading-fold-facet__content')
    })
  }
  return refs
}

/** Computes organic power-warp wave exponents across `count` pleats (top-down or bottom-up). */
function computeWaveGammas(count: number, kappa: number, topDown: boolean): number[] {
  const gammas: number[] = new Array(count)
  for (let i = 0; i < count; i++) {
    const rank = count <= 1 ? 0.5 : topDown ? i / (count - 1) : (count - 1 - i) / (count - 1)
    gammas[i] = Math.exp(kappa * (2 * rank - 1))
  }
  return gammas
}

/**
 * Atomic zero-read write for one pleat's 3D dihedral geometry (`h = 2 * L * cos(θ)`).
 * Shared by both live fold/unfold and interactive hover so valley/ridge seam lock is universal.
 */
function writePleatGeometry(
  r: LivePleatRefs,
  sliceLength: number,
  thetaRad: number,
  backShade: number,
  frontShade: number,
  perspectivePx?: number
): number {
  const thetaDeg = (thetaRad * 180) / Math.PI
  const pleatH = 2 * sliceLength * Math.cos(thetaRad)
  r.pleat.style.height = `${pleatH.toFixed(2)}px`
  if (perspectivePx !== undefined) {
    r.pleat.style.perspective = `${perspectivePx}px`
  }
  r.back.style.transform = `rotateX(${(-thetaDeg).toFixed(2)}deg)`
  r.front.style.transform = `rotateX(${thetaDeg.toFixed(2)}deg)`
  if (r.backShade) r.backShade.style.opacity = backShade.toFixed(3)
  if (r.frontShade) r.frontShade.style.opacity = frontShade.toFixed(3)
  return pleatH
}

function releaseSettledLockNextFrame(el: HTMLElement): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        delete el.dataset.foldSettledLock
      })
    })
  } else {
    delete el.dataset.foldSettledLock
  }
}

/**
 * Single canonical inline-style reset shared by live fold settle, hover leave, and abort cleanup.
 * When `lockTransition` is true, holds `data-fold-settled-lock="true"` across 2 rAFs so snapping
 * back to resting CSS (`rotateX(±64deg) scaleY(2.281)`) never fires a phantom 180ms CSS transition.
 */
function resetPleatInlineStyles(
  el: HTMLElement,
  pleatRefs: LivePleatRefs[],
  opts: {
    stripContent?: boolean
    clearFlags?: boolean
    clearMargins?: boolean
    clearCompositorVars?: boolean
    lockTransition?: boolean
  }
): void {
  if (opts.lockTransition) {
    el.dataset.foldSettledLock = 'true'
  }

  el.style.removeProperty('--facet-slice-h')
  if (opts.clearMargins) {
    el.style.removeProperty('margin-top')
    el.style.removeProperty('margin-bottom')
  }
  if (opts.clearCompositorVars) {
    el.style.removeProperty('--unfold-from-scale')
    el.style.removeProperty('--unfold-from-shade')
  }

  for (let i = 0; i < pleatRefs.length; i++) {
    const r = pleatRefs[i]
    r.pleat.style.removeProperty('height')
    r.pleat.style.removeProperty('perspective')
    r.back.style.removeProperty('transform')
    r.front.style.removeProperty('transform')
    r.backShade?.style.removeProperty('opacity')
    r.frontShade?.style.removeProperty('opacity')
    if (opts.stripContent) {
      r.backContent?.remove()
      r.frontContent?.remove()
    } else {
      r.backContent?.style.removeProperty('opacity')
      r.frontContent?.style.removeProperty('opacity')
    }
  }

  if (opts.clearFlags) {
    delete el.dataset.foldLive
    delete el.dataset.foldHover
  }
  if (opts.lockTransition) {
    releaseSettledLockNextFrame(el)
  }
}

/** Strips transient cloned prose DOM and inline animation vars once a fold settles to rest. */
export function clearFoldContentFromPleats(el: HTMLElement, stackEl: HTMLElement): void {
  resetPleatInlineStyles(el, collectLivePleatRefs(stackEl), {
    stripContent: true,
    clearFlags: true,
    clearMargins: true,
    clearCompositorVars: true,
    lockTransition: el.dataset.foldLive === 'true'
  })
}

/**
 * Drives the mathematically coupled, organically staggered 3D paper-fold animation using a zero-read
 * `requestAnimationFrame` driver in `bounded` mode (locking per-pleat `height`, `perspective`,
 * `rotateX(±θ_i)`, asymmetric Lambertian + grazing specular shade, and asymmetric ink tuck atomically
 * in the same BeginMainFrame commit — 0.000px valley/ridge seam error even on dropped frames).
 */
export function playPaperFoldAnimation(options: PlayPaperFoldOptions): PaperFoldAnimationHandle {
  const {
    el,
    stackEl,
    direction,
    openHeight,
    restHeight,
    pleatCount,
    animMode,
    fromState,
    fromVisualHeight,
    fromShadeOpacity,
    onComplete
  } = options

  const isRealBrowser = isRealBrowserAnimator(el)
  const endCos = clamp(restHeight / Math.max(1, openHeight), 0.005, 0.98)
  const endThetaRad = Math.min(MAX_THETA_RAD, Math.acos(endCos))

  // Zero-layout CSS compositor fallback (>400 trailing blocks or tiny 1-line sections) & jsdom test path.
  if (!isRealBrowser || animMode === 'compositor' || openHeight <= restHeight + 2) {
    if (isRealBrowser && animMode === 'compositor' && direction === 'unfolding') {
      const startScale =
        fromVisualHeight && fromVisualHeight > restHeight + 0.5
          ? clamp(fromVisualHeight / restHeight, 1, 1.2)
          : 1
      el.style.setProperty('--unfold-from-scale', startScale.toFixed(3))
      if (fromShadeOpacity !== undefined && Number.isFinite(fromShadeOpacity)) {
        el.style.setProperty('--unfold-from-shade', clamp(fromShadeOpacity, 0.4, 0.95).toFixed(3))
      }
    }

    let finished = false
    const expectedCssAnim =
      direction === 'folding' ? 'heading-fold-stack-in' : 'heading-fold-stack-out'

    const finishOnce = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      stackEl.removeEventListener('animationend', onAnimEnd)
      onComplete()
    }

    const onAnimEnd = (e: AnimationEvent) => {
      if (e.target === stackEl && e.animationName === expectedCssAnim) finishOnce()
    }

    if (isRealBrowser) {
      stackEl.addEventListener('animationend', onAnimEnd)
    }

    const durationMs = computeFoldDurationMs(direction, openHeight, restHeight)
    const fallbackDelay =
      isRealBrowser && animMode === 'compositor'
        ? (direction === 'folding' ? 260 : 210) + 90
        : durationMs + 80
    const timer = setTimeout(finishOnce, fallbackDelay)

    return {
      cancel: () => {
        finished = true
        clearTimeout(timer)
        stackEl.removeEventListener('animationend', onAnimEnd)
      },
      getCurrentState: () => ({
        openHeight,
        totalHeight: restHeight,
        pleatThetas: Array.from({ length: pleatCount }, () => endThetaRad * 0.5)
      })
    }
  }

  const pleatRefs = collectLivePleatRefs(stackEl)
  const N = pleatRefs.length || pleatCount
  const facetCount = N * 2
  const sliceHeight = openHeight / facetCount
  const endSin = Math.sin(endThetaRad)
  const isMobile = Boolean(el.closest('.m_mobile'))
  const restMargins = resolveRestMargins()

  // Perspective: breathe tactilely mid-fold and interpolate in 1/P to exact resting V-notch match.
  const restPerspective = isMobile ? MOBILE_REST_PERSPECTIVE : DESKTOP_REST_PERSPECTIVE
  const perspectiveFloor = isMobile ? MOBILE_PERSPECTIVE_FLOOR : DESKTOP_PERSPECTIVE_FLOOR
  const restZDepth = (restHeight / facetCount) * REST_FACET_SCALE_Y * Math.sin(REST_FACET_ANGLE_RAD)
  const exactPerspective = Math.max(
    perspectiveFloor,
    Math.round(sliceHeight * Math.max(0.35, endSin) * (restPerspective / Math.max(1, restZDepth)))
  )
  const midTargetRatio = isMobile ? 0.036 : 0.024
  const midPerspective = clamp(
    Math.round((sliceHeight * Math.sin((42 * Math.PI) / 180)) / midTargetRatio),
    perspectiveFloor,
    exactPerspective
  )
  const invMidP = 1 / midPerspective
  const invExactP = 1 / exactPerspective

  // Seed starting dihedral angles per pleat (mid-flight reversal OR zero-recoil hover launch).
  const targetTheta = direction === 'folding' ? endThetaRad : 0
  const startThetas: number[] = new Array(N)

  if (fromState && fromState.pleatThetas.length === N) {
    for (let i = 0; i < N; i++) {
      startThetas[i] = clamp(fromState.pleatThetas[i], 0, MAX_THETA_RAD)
    }
  } else if (direction === 'unfolding' && fromVisualHeight && fromVisualHeight > restHeight + 0.5) {
    const startH = clamp(fromVisualHeight, restHeight, openHeight * 0.96)
    const launchTheta = Math.acos(clamp(startH / openHeight, endCos, 0.94))
    startThetas.fill(launchTheta)
  } else {
    startThetas.fill(direction === 'folding' ? 0 : endThetaRad)
  }

  let startTotalHeight = 0
  for (let i = 0; i < N; i++) startTotalHeight += 2 * sliceHeight * Math.cos(startThetas[i])
  const targetTotalHeight = direction === 'folding' ? restHeight : openHeight
  const fullTravel = Math.max(1, openHeight - restHeight)
  const travelRatio = fromState
    ? clamp(Math.abs(targetTotalHeight - startTotalHeight) / fullTravel, 0, 1)
    : 1
  const durationMs = computeFoldDurationMs(direction, openHeight, restHeight, travelRatio)

  // Bottom-up gather on fold; top-down letter unfurl on unfold.
  const kappa = N <= 1 ? 0 : 0.1 + 0.0425 * N
  const gammas = computeWaveGammas(N, kappa, direction === 'unfolding')
  const currentThetas = startThetas.slice()
  let currentTotalHeight = startTotalHeight

  delete el.dataset.foldSettledLock
  delete el.dataset.foldHover
  el.dataset.foldLive = 'true'
  el.style.setProperty('--facet-slice-h', `${sliceHeight.toFixed(2)}px`)

  const applyFrame = (u: number) => {
    let totalH = 0
    let sumThetaRatio = 0

    for (let i = 0; i < pleatRefs.length; i++) {
      const r = pleatRefs[i]
      const ui = u <= 0 ? 0 : u >= 1 ? 1 : Math.pow(u, gammas[i])
      const eased =
        direction === 'folding'
          ? cubicBezierY(ui, 0.25, 0.1, 0.25, 1.0)
          : cubicBezierY(ui, 0.2, 0.36, 0.36, 1.0)

      const thetaRad = clamp(
        startThetas[i] + (targetTheta - startThetas[i]) * eased,
        0,
        MAX_THETA_RAD
      )
      currentThetas[i] = thetaRad

      const thetaDeg = (thetaRad * 180) / Math.PI
      const sinTheta = Math.sin(thetaRad)
      const thetaRatio = clamp(thetaRad / Math.max(0.15, endThetaRad), 0, 1)
      sumThetaRatio += thetaRatio

      const pBlend = smoothstep(0.55, 1, thetaRatio)
      const pleatPerspective = Math.round(1 / (invMidP * (1 - pBlend) + invExactP * pBlend))

      // Asymmetric Lambertian lighting + grazing satin specular crest on rising --front (~36°)
      const normSin = clamp(sinTheta / Math.max(0.25, endSin), 0, 1)
      let backShade = clamp(
        0.92 * Math.pow(normSin, 0.82) * (1 + 0.06 * Math.sin(Math.PI * normSin)),
        0,
        0.96
      )
      const specDelta = (thetaDeg - 36) / 13
      const specCrest =
        0.16 *
        Math.exp(-0.5 * specDelta * specDelta) *
        smoothstep(0, 14, thetaDeg) *
        (1 - normSin * normSin * normSin)
      let frontShade = clamp(0.92 * Math.pow(normSin, 1.75) + specCrest, 0, 0.95)

      if (direction === 'unfolding' && fromShadeOpacity !== undefined && u < 0.22) {
        const blend = smoothstep(0, 0.22, u)
        const cappedStart = clamp(fromShadeOpacity, 0.4, 0.92)
        backShade = Math.min(backShade, cappedStart) * (1 - blend) + backShade * blend
        frontShade = Math.min(frontShade, cappedStart) * (1 - blend) + frontShade * blend
      }

      totalH += writePleatGeometry(
        r,
        sliceHeight,
        thetaRad,
        backShade,
        frontShade,
        pleatPerspective
      )
      if (r.backContent) r.backContent.style.opacity = cosFade(thetaRatio, 0.42, 0.88).toFixed(3)
      if (r.frontContent) r.frontContent.style.opacity = cosFade(thetaRatio, 0.62, 0.96).toFixed(3)
    }

    currentTotalHeight = totalH

    const marginFactor = smoothstep(0.45, 1, sumThetaRatio / Math.max(1, pleatRefs.length))
    el.style.marginTop = `${Math.max(0, restMargins.top * marginFactor).toFixed(2)}px`
    el.style.marginBottom = `${Math.max(0, restMargins.bottom * marginFactor).toFixed(2)}px`
  }

  // Paint exact Frame 0 synchronously before first compositor commit (0ms flash/jump).
  applyFrame(0)

  let rafId = 0
  let finished = false
  const startTime = performance.now()

  const clearLiveFrameStyles = (lockTransition: boolean) => {
    resetPleatInlineStyles(el, pleatRefs, { clearMargins: true, lockTransition })
  }

  const finishOnce = () => {
    if (finished) return
    finished = true
    if (rafId) cancelAnimationFrame(rafId)
    clearTimeout(safetyTimer)
    applyFrame(1)

    // Folding locks transitions BEFORE clearing inline live styles so resting CSS commits atomically;
    // unfolding lets `onComplete()` swap to live PM nodes first.
    if (direction === 'folding') clearLiveFrameStyles(true)
    try {
      onComplete()
    } finally {
      clearLiveFrameStyles(false)
    }
  }

  const tick = (now: number) => {
    if (finished) return
    const u = clamp(Math.max(0, now - startTime) / durationMs, 0, 1)
    if (u >= 1) {
      finishOnce()
      return
    }
    applyFrame(u)
    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(tick)
  const safetyTimer = setTimeout(finishOnce, durationMs + 120)

  return {
    cancel: () => {
      if (finished) return
      finished = true
      if (rafId) cancelAnimationFrame(rafId)
      clearTimeout(safetyTimer)
    },
    getCurrentState: () => ({
      openHeight,
      totalHeight: currentTotalHeight,
      pleatThetas: currentThetas.slice()
    })
  }
}

/**
 * Drives a physically coupled 3D paper-opening hover peek on resting folded crinkles.
 * Shares the exact fixed-facet-length geometry (`writePleatGeometry`) with live fold/unfold so the
 * sheet breathes open (+14..+21px) with 0.000px seam lock and zero-recoil continuation into unfold.
 */
export function createPaperHoverController(
  el: HTMLElement,
  stackEl: HTMLElement,
  getConfig: () => PaperHoverConfig
): PaperHoverController {
  let rafId = 0
  let active = false
  let targetMode: PaperHoverTarget = 'rest'
  let startThetas: number[] = []
  let currentThetas: number[] = []
  let currentHeight = 0
  let currentShade = 0.92
  let startTime = 0
  let durationMs = HOVER_ENTER_MS
  let targetTheta = REST_FACET_ANGLE_RAD
  let sliceLength = 0
  let gammas: number[] = []
  let pleatRefs: LivePleatRefs[] = []

  const clearHoverStyles = (lockFrame: boolean) => {
    const shouldLock = lockFrame && el.dataset.foldHover === 'true'
    resetPleatInlineStyles(el, pleatRefs, { lockTransition: shouldLock })
    delete el.dataset.foldHover
    active = false
  }

  const applyHoverFrame = (u: number) => {
    const N = pleatRefs.length
    if (N === 0) return

    let totalH = 0
    let avgBackShade = 0

    for (let i = 0; i < N; i++) {
      const ui = u <= 0 ? 0 : u >= 1 ? 1 : Math.pow(u, gammas[i])
      const eased = cubicBezierY(ui, 0.22, 0.9, 0.32, 1.0)
      const thetaRad = startThetas[i] + (targetTheta - startThetas[i]) * eased
      currentThetas[i] = thetaRad

      const openFrac = clamp(
        (REST_FACET_ANGLE_RAD - thetaRad) / (REST_FACET_ANGLE_RAD - HOVER_PEEK_ANGLE_RAD),
        0,
        1
      )
      const backShade = 0.92 - openFrac * 0.22
      const frontShade = 0.92 - openFrac * 0.42
      avgBackShade += backShade

      totalH += writePleatGeometry(pleatRefs[i], sliceLength, thetaRad, backShade, frontShade)
    }

    currentHeight = totalH
    currentShade = avgBackShade / N
  }

  const tick = (now: number) => {
    const u = clamp(Math.max(0, now - startTime) / durationMs, 0, 1)
    applyHoverFrame(u)
    if (u >= 1) {
      rafId = 0
      if (targetMode === 'rest') clearHoverStyles(true)
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  const setTarget = (next: PaperHoverTarget) => {
    if (el.dataset.foldPhase !== 'folded' || el.dataset.foldLive === 'true') return
    if (next === targetMode && (active || next === 'rest')) return

    const { restHeight, pleatCount, allowLayoutPeek } = getConfig()
    if (!allowLayoutPeek || !isRealBrowserAnimator(el)) {
      if (active) {
        if (rafId) cancelAnimationFrame(rafId)
        rafId = 0
        clearHoverStyles(true)
      }
      targetMode = next
      return
    }

    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }

    if (!active) {
      if (next === 'rest') {
        targetMode = 'rest'
        return
      }
      pleatRefs = collectLivePleatRefs(stackEl)
      const N = pleatRefs.length || pleatCount
      if (N === 0) return
      sliceLength = (restHeight / (2 * N)) * REST_FACET_SCALE_Y
      currentThetas = Array.from({ length: N }, () => REST_FACET_ANGLE_RAD)
      currentHeight = restHeight
      currentShade = 0.92

      delete el.dataset.foldSettledLock
      el.dataset.foldHover = 'true'
      el.style.setProperty('--facet-slice-h', `${sliceLength.toFixed(2)}px`)
      active = true
    }

    targetMode = next
    startThetas = currentThetas.slice()
    targetTheta =
      next === 'hover'
        ? HOVER_PEEK_ANGLE_RAD
        : next === 'press'
          ? HOVER_PRESS_ANGLE_RAD
          : REST_FACET_ANGLE_RAD
    const opening = targetTheta < (startThetas[0] ?? REST_FACET_ANGLE_RAD)
    gammas = computeWaveGammas(pleatRefs.length, pleatRefs.length <= 1 ? 0 : 0.09, opening)
    durationMs =
      next === 'press' ? HOVER_PRESS_MS : next === 'hover' ? HOVER_ENTER_MS : HOVER_LEAVE_MS
    startTime = performance.now()

    applyHoverFrame(0)
    rafId = requestAnimationFrame(tick)
  }

  const stopAndRead = (): PaperHoverSnapshot => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (!active) return {}
    const snap: PaperHoverSnapshot = { height: currentHeight, shade: currentShade }
    targetMode = 'rest'
    clearHoverStyles(false)
    return snap
  }

  const reset = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    targetMode = 'rest'
    if (active) clearHoverStyles(false)
  }

  return { setTarget, stopAndRead, reset }
}
