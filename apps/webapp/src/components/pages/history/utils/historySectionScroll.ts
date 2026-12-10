import type { Editor } from '@tiptap/react'

export const DESKTOP_SECTION_TOP_PADDING_PX = 32
export const MOBILE_SECTION_TOP_PADDING_PX = 20
export const SETTLE_IDLE_MS = 150
export const MAX_SETTLE_CORRECTIONS = 3
export const SETTLE_TIMEOUT_MS = 3000

const SETTLE_DRIFT_THRESHOLD_PX = 4
const FOCUSED_HEADING_ABOVE_MARGIN_PX = 50
const ANCHOR_MIN_VISIBLE_PX = 4
const MAX_RESTORE_ANCHOR_CANDIDATES = 3
const SCROLL_EPSILON_PX = 1
const MOBILE_BREAKPOINT_PX = 768
const USER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

function isNonContentScrollChild(el: HTMLElement): boolean {
  return (
    el.classList.contains('history-section-boundary') ||
    el.classList.contains('heading-fold-hidden') ||
    el.classList.contains('heading-fold-crinkle')
  )
}

function isElementVisibleForScroll(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.closest('.hidden') != null) return false
  return el.getClientRects().length > 0
}

/** Captures visible anchor candidates before fold restore so exiting section scope preserves scroll position. */
export function captureRestoreScrollAnchor(editor: Editor): (() => void) | null {
  if (editor.isDestroyed) return null
  const scroller = editor.view.dom.closest<HTMLElement>('.editorWrapper')
  if (!scroller) return null

  const scrollerRect = scroller.getBoundingClientRect()
  const candidates: Array<{ el: HTMLElement; topBefore: number }> = []
  const seen = new Set<HTMLElement>()

  const pushCandidate = (el: HTMLElement, rect: DOMRect) => {
    if (seen.has(el) || rect.height <= 0) return
    seen.add(el)
    candidates.push({ el, topBefore: rect.top })
  }

  const focusedHeading = editor.view.dom.querySelector<HTMLElement>(
    '.history-section-focused-heading'
  )
  if (focusedHeading && focusedHeading.getClientRects().length > 0) {
    const r = focusedHeading.getBoundingClientRect()
    if (
      r.top >= scrollerRect.top - FOCUSED_HEADING_ABOVE_MARGIN_PX &&
      r.top <= scrollerRect.bottom
    ) {
      pushCandidate(focusedHeading, r)
    }
  }

  const children = editor.view.dom.children
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]
    if (!(child instanceof HTMLElement) || isNonContentScrollChild(child)) continue
    if (child.getClientRects().length === 0) continue
    const r = child.getBoundingClientRect()
    if (
      r.height <= 0 ||
      r.bottom <= scrollerRect.top + ANCHOR_MIN_VISIBLE_PX ||
      r.top >= scrollerRect.bottom
    ) {
      continue
    }
    pushCandidate(child, r)
    if (candidates.length >= MAX_RESTORE_ANCHOR_CANDIDATES) break
  }

  if (candidates.length === 0) return null

  return () => {
    if (!scroller.isConnected) return
    for (const candidate of candidates) {
      if (!candidate.el.isConnected || candidate.el.getClientRects().length === 0) continue
      const delta = candidate.el.getBoundingClientRect().top - candidate.topBefore
      if (Math.abs(delta) > SCROLL_EPSILON_PX) {
        scroller.scrollTo({
          top: Math.max(0, scroller.scrollTop + delta),
          behavior: 'instant'
        })
      }
      return
    }
  }
}

export function resolveChildElementAtOffset(root: HTMLElement, offset: number): HTMLElement | null {
  const children = root.childNodes
  if (children.length === 0) return null

  const clampedStart = Math.max(0, Math.min(offset, children.length - 1))
  let fallbackVisible: HTMLElement | null = null

  const scan = (start: number, step: 1 | -1): HTMLElement | null => {
    for (let i = start; i >= 0 && i < children.length; i += step) {
      const child = children[i]
      if (!(child instanceof HTMLElement)) continue
      if (!isNonContentScrollChild(child)) return child
      if (!fallbackVisible && !child.classList.contains('heading-fold-hidden')) {
        fallbackVisible = child
      }
    }
    return null
  }

  return scan(clampedStart, 1) ?? scan(clampedStart - 1, -1) ?? fallbackVisible
}

export function resolveScrollTargetElement(editor: Editor, pos: number): HTMLElement | null {
  if (editor.isDestroyed) return null
  const clamped = Math.max(0, Math.min(pos, editor.state.doc.content.size))
  const root = editor.view.dom

  const nodeDom = editor.view.nodeDOM(clamped)
  if (nodeDom instanceof HTMLElement && nodeDom !== root) {
    return nodeDom
  }

  let domAt: { node: Node; offset: number }
  try {
    domAt = editor.view.domAtPos(clamped)
  } catch {
    return null
  }

  if (domAt.node === root) return resolveChildElementAtOffset(root, domAt.offset)
  if (domAt.node instanceof HTMLElement) return domAt.node
  if (domAt.node.parentElement && domAt.node.parentElement !== root) return domAt.node.parentElement
  return null
}

export function getSectionScrollTopPadding(scroller: HTMLElement): number {
  if (scroller.classList.contains('history-mobile-editor')) {
    return MOBILE_SECTION_TOP_PADDING_PX
  }
  if (typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT_PX) {
    return MOBILE_SECTION_TOP_PADDING_PX
  }
  return DESKTOP_SECTION_TOP_PADDING_PX
}

export function computeScrollTopForTarget(params: {
  scrollerScrollTop: number
  scrollerTop: number
  scrollerClientHeight: number
  targetTop: number
  targetHeight: number
  block: 'start' | 'center'
  topPadding: number
}): number {
  const {
    scrollerScrollTop,
    scrollerTop,
    scrollerClientHeight,
    targetTop,
    targetHeight,
    block,
    topPadding
  } = params
  const relativeTop = scrollerScrollTop + (targetTop - scrollerTop)
  if (block === 'start') {
    return Math.max(0, relativeTop - topPadding)
  }
  const centerOffset = Math.max(0, (scrollerClientHeight - targetHeight) / 2)
  return Math.max(0, relativeTop - centerOffset)
}

function applyScrollerScroll(
  scroller: HTMLElement,
  target: HTMLElement,
  block: 'start' | 'center',
  behavior: ScrollBehavior,
  topPadding: number
): void {
  const scrollerRect = scroller.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  const top = computeScrollTopForTarget({
    scrollerScrollTop: scroller.scrollTop,
    scrollerTop: scrollerRect.top,
    scrollerClientHeight: scroller.clientHeight,
    targetTop: targetRect.top,
    targetHeight: targetRect.height,
    block,
    topPadding
  })
  scroller.scrollTo({ top, behavior })
}

type ScrollDocPosResult = {
  scroller: HTMLElement | null
  topPadding: number
}

function scrollDocPos(
  editor: Editor,
  pos: number,
  options: { block: 'start' | 'center'; behavior: ScrollBehavior }
): ScrollDocPosResult | null {
  if (editor.isDestroyed || !editor.view.dom.isConnected) return null
  const target = resolveScrollTargetElement(editor, pos)
  if (!target || !isElementVisibleForScroll(target)) return null

  const scroller = editor.view.dom.closest<HTMLElement>('.editorWrapper')
  if (scroller) {
    const topPadding = getSectionScrollTopPadding(scroller)
    applyScrollerScroll(scroller, target, options.block, options.behavior, topPadding)
    return { scroller, topPadding }
  }

  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: options.block, behavior: options.behavior })
    return { scroller: null, topPadding: 0 }
  }
  return null
}

function afterTwoFrames(onReady: () => void, onCancel?: () => void): () => void {
  let done = false
  let raf1: number | null = null
  let raf2: number | null = null

  raf1 = requestAnimationFrame(() => {
    raf1 = null
    if (done) return
    raf2 = requestAnimationFrame(() => {
      raf2 = null
      if (done) return
      done = true
      onReady()
    })
  })

  return () => {
    if (done) return
    done = true
    if (raf1 != null) cancelAnimationFrame(raf1)
    if (raf2 != null) cancelAnimationFrame(raf2)
    raf1 = null
    raf2 = null
    onCancel?.()
  }
}

function startLazyMediaSettleLoop(params: {
  editor: Editor
  scroller: HTMLElement
  targetPos: number
  topPadding: number
  onStop?: () => void
}): () => void {
  const { editor, scroller, targetPos, topPadding, onStop } = params
  let active = true
  let corrections = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let capTimer: ReturnType<typeof setTimeout> | null = null
  let observer: ResizeObserver | null = null

  const stop = (): void => {
    if (!active) return
    active = false
    if (idleTimer != null) clearTimeout(idleTimer)
    if (capTimer != null) clearTimeout(capTimer)
    idleTimer = null
    capTimer = null
    observer?.disconnect()
    observer = null
    if (typeof window !== 'undefined') {
      for (const type of USER_INPUT_EVENTS) {
        window.removeEventListener(type, stop, true)
      }
    }
    onStop?.()
  }

  const checkDrift = (): void => {
    if (!active) return
    if (editor.isDestroyed || !editor.view.dom.isConnected || !scroller.isConnected) {
      stop()
      return
    }
    const target = resolveScrollTargetElement(editor, targetPos)
    if (!target || !isElementVisibleForScroll(target)) {
      stop()
      return
    }

    const scrollerRect = scroller.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const drift = targetRect.top - scrollerRect.top - topPadding
    if (Math.abs(drift) <= SETTLE_DRIFT_THRESHOLD_PX) return

    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const canMove =
      drift > 0 ? scroller.scrollTop < maxScrollTop - SCROLL_EPSILON_PX : scroller.scrollTop > 0
    if (!canMove) {
      // Bottom-of-doc sections cannot scroll further yet; stay alive so later lazy-media
      // expansion above the section (which grows `scrollHeight`) still corrects within budget.
      return
    }

    applyScrollerScroll(scroller, target, 'start', 'instant', topPadding)
    corrections += 1
    if (corrections >= MAX_SETTLE_CORRECTIONS) {
      stop()
    }
  }

  const scheduleCheck = (): void => {
    if (!active) return
    if (idleTimer != null) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimer = null
      checkDrift()
    }, SETTLE_IDLE_MS)
  }

  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(scheduleCheck)
    observer.observe(editor.view.dom)
  }

  capTimer = setTimeout(stop, SETTLE_TIMEOUT_MS)

  if (typeof window !== 'undefined') {
    for (const type of USER_INPUT_EVENTS) {
      window.addEventListener(type, stop, { capture: true, passive: true })
    }
  }

  return stop
}

export function scheduleHistorySectionScroll(params: {
  editor: Editor
  targetPos: number
  onLanded?: () => void
  onDone?: () => void
}): () => void {
  const { editor, targetPos, onLanded, onDone } = params
  let doneCalled = false
  let settleCleanup: (() => void) | null = null

  const finishOnce = (): void => {
    if (doneCalled) return
    doneCalled = true
    onDone?.()
  }

  const cancelFrames = afterTwoFrames(() => {
    const landed = scrollDocPos(editor, targetPos, { block: 'start', behavior: 'instant' })
    if (!landed) {
      finishOnce()
      return
    }
    onLanded?.()
    if (!landed.scroller) {
      finishOnce()
      return
    }
    settleCleanup = startLazyMediaSettleLoop({
      editor,
      scroller: landed.scroller,
      targetPos,
      topPadding: landed.topPadding,
      onStop: finishOnce
    })
  }, finishOnce)

  return () => {
    cancelFrames()
    settleCleanup?.()
    settleCleanup = null
    finishOnce()
  }
}

interface HistoryScrollCoordinator {
  cancelLanding: () => void
  resetSection: () => void
  resetWholeDoc: () => void
  resetAll: () => void
  landOnSection: (editor: Editor, key: string, targetPos: number) => void
  landOnWholeDocStep: (
    editor: Editor,
    key: string,
    targetPos: number,
    beforeScroll?: () => void
  ) => (() => void) | undefined
  scrollToStep: (
    editor: Editor,
    targetPos: number,
    behavior: ScrollBehavior,
    beforeScroll?: () => void
  ) => () => void
}

/** Coordinates one-shot section, whole-doc, and step-click scrolls so version switches and step clicks never fight. */
export function createHistoryScrollCoordinator(): HistoryScrollCoordinator {
  let sectionScrollKey: string | null = null
  let wholeDocScrollKey: string | null = null
  let activeLanding: { key: string; cancel: () => void } | null = null

  const cancelLanding = (): void => {
    activeLanding?.cancel()
    activeLanding = null
  }

  const startLanding = (key: string, start: (onDone: () => void) => () => void): (() => void) => {
    cancelLanding()
    const handle: { key: string; cancel: () => void } = { key, cancel: () => {} }
    activeLanding = handle
    const onDone = () => {
      if (activeLanding === handle) activeLanding = null
    }
    handle.cancel = start(onDone)
    return () => {
      if (activeLanding === handle) cancelLanding()
      else handle.cancel()
    }
  }

  return {
    cancelLanding,

    resetSection() {
      sectionScrollKey = null
      cancelLanding()
    },

    resetWholeDoc() {
      wholeDocScrollKey = null
    },

    resetAll() {
      sectionScrollKey = null
      wholeDocScrollKey = null
      cancelLanding()
    },

    landOnSection(editor, key, targetPos) {
      if (sectionScrollKey === key || activeLanding?.key === key) return
      startLanding(key, (onDone) =>
        scheduleHistorySectionScroll({
          editor,
          targetPos,
          onLanded: () => {
            sectionScrollKey = key
          },
          onDone
        })
      )
    },

    landOnWholeDocStep(editor, key, targetPos, beforeScroll) {
      if (wholeDocScrollKey === key || activeLanding?.key === key) return undefined
      cancelLanding()
      beforeScroll?.()
      return startLanding(key, (onDone) =>
        afterTwoFrames(() => {
          if (scrollDocPos(editor, targetPos, { block: 'center', behavior: 'instant' }) !== null) {
            wholeDocScrollKey = key
          }
          onDone()
        }, onDone)
      )
    },

    scrollToStep(editor, targetPos, behavior, beforeScroll) {
      cancelLanding()
      beforeScroll?.()
      return startLanding(`step:${targetPos}`, (onDone) => {
        let done = false
        const rafId = requestAnimationFrame(() => {
          if (done) return
          done = true
          scrollDocPos(editor, targetPos, { behavior, block: 'center' })
          onDone()
        })
        return () => {
          if (done) return
          done = true
          cancelAnimationFrame(rafId)
          onDone()
        }
      })
    }
  }
}
