import { canDesktopEditorBeEditable } from '@services/desktopReadingMode'
import { useStore } from '@stores'
import { MOTION_OVERLAY_IN_MS, prefersReducedMotion } from '@utils/motion'
import { type SashReleaseStep, stepSashRelease } from '@utils/resolveDesktopPadGeometry'
import { useCallback, useRef, useState } from 'react'

import { transitionGate, writeCssVar } from './store'

export type SashInputKind = 'pointer' | 'mouse'
export interface SashPointerMeta {
  pointerId: number
  captureEl: HTMLElement
}

/**
 * Detach drifting body-selection comment chips while TOC or Right Dock reflows the
 * document sheet vertically. `selectionChatPlugin` reuses and repositions it on next selection.
 */
export function hideSelectionCommentDock(): void {
  if (typeof document === 'undefined') return
  document.querySelectorAll<HTMLElement>('.ha-selection-comment-dock').forEach((el) => {
    // Blur before detaching: Chromium fires `blur` synchronously inside `Element.remove()`
    // on a focused element, which throws `NotFoundError` if a blur listener removes it first.
    const active = document.activeElement
    if (active instanceof HTMLElement && el.contains(active)) {
      active.blur()
    }
    if (el.isConnected) el.remove()
  })
}

const easeOutQuad = (t: number): number => 1 - (1 - t) * (1 - t)

/** Tweens a numeric value over `durationMs`, returning `null` if completed synchronously. */
export function runCssVarTween(params: {
  from: number
  to: number
  durationMs: number
  onFrame: (value: number) => void
  onComplete: () => void
}): (() => void) | null {
  const { from, to, durationMs, onFrame, onComplete } = params
  if (durationMs <= 0 || Math.round(from) === Math.round(to) || typeof window === 'undefined') {
    onFrame(to)
    onComplete()
    return null
  }

  let cancelled = false
  let rafId: number | null = null
  const startTime = performance.now()

  const tick = (now: number) => {
    if (cancelled) return
    const progress = Math.min(1, Math.max(0, (now - startTime) / durationMs))
    const value = from + (to - from) * easeOutQuad(progress)
    onFrame(value)
    if (progress >= 1) {
      rafId = null
      onComplete()
      return
    }
    rafId = window.requestAnimationFrame(tick)
  }

  onFrame(from)
  rafId = window.requestAnimationFrame(tick)

  return () => {
    cancelled = true
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
  }
}

export interface SashDragConfig {
  axis: 'x' | 'y'
  /** +1 when dragging right/down grows the surface (TOC); -1 when dragging left/up grows it (Chat). */
  sign: 1 | -1
  cursor: 'col-resize' | 'row-resize'
  startClientCoord: number
  startSize: number
  minSize: number
  snapSize: number
  maxSize: number
  collapsedSize: number
  disableSnapToHide: boolean
  detachCommentDock: boolean
  kind: SashInputKind
  pointerMeta?: SashPointerMeta
  onPaint: (painted: number, intended: number) => void
  onRelease: (step: SashReleaseStep, lastPaint: number) => void
  onAbort?: () => void
}

export function createSashDrag(config: SashDragConfig): () => void {
  const releaseDragToken = transitionGate.beginDrag()
  document.body.style.userSelect = 'none'
  document.body.style.cursor = config.cursor
  if (config.detachCommentDock) hideSelectionCommentDock()

  const editor = useStore.getState().settings.editor.instance
  const wasEditable = Boolean(editor?.isEditable)
  if (wasEditable) editor?.setEditable(false)

  let lastPaint = config.startSize
  let lastIntended = config.startSize
  let pendingCoord: number | null = null
  let moveRaf: number | null = null
  let ended = false

  const applyCoord = (coord: number) => {
    const intended = config.startSize + (coord - config.startClientCoord) * config.sign
    lastIntended = intended
    const painted =
      intended >= config.minSize
        ? Math.min(config.maxSize, intended)
        : config.disableSnapToHide
          ? config.minSize
          : Math.max(config.collapsedSize, intended)
    lastPaint = painted
    config.onPaint(painted, intended)
  }

  const cancelMoveFrame = () => {
    if (moveRaf === null) return
    window.cancelAnimationFrame(moveRaf)
    moveRaf = null
  }

  const flushMove = () => {
    cancelMoveFrame()
    const coord = pendingCoord
    pendingCoord = null
    if (coord !== null) applyCoord(coord)
  }

  const queueCoord = (coord: number) => {
    pendingCoord = coord
    if (moveRaf !== null) return
    moveRaf = window.requestAnimationFrame(() => {
      moveRaf = null
      flushMove()
    })
  }

  const onPointerMove = (event: PointerEvent) => {
    if (config.pointerMeta && event.pointerId !== config.pointerMeta.pointerId) return
    event.preventDefault()
    queueCoord(config.axis === 'x' ? event.clientX : event.clientY)
  }

  const onMouseMove = (event: MouseEvent) => {
    event.preventDefault()
    queueCoord(config.axis === 'x' ? event.clientX : event.clientY)
  }

  const cleanup = (isAbort: boolean) => {
    if (ended) return
    ended = true
    cancelMoveFrame()
    pendingCoord = null

    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', onPointerEnd)
    document.removeEventListener('pointercancel', onPointerEnd)
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseEnd)

    if (config.pointerMeta) {
      try {
        if (config.pointerMeta.captureEl.hasPointerCapture(config.pointerMeta.pointerId)) {
          config.pointerMeta.captureEl.releasePointerCapture(config.pointerMeta.pointerId)
        }
      } catch {
        // capture already released
      }
    }

    document.body.style.userSelect = ''
    document.body.style.cursor = ''

    if (
      wasEditable &&
      editor &&
      !editor.isDestroyed &&
      !editor.isEditable &&
      canDesktopEditorBeEditable()
    ) {
      editor.setEditable(true)
    }

    releaseDragToken()
    if (isAbort) config.onAbort?.()
  }

  const commitRelease = () => {
    // Release must see the last pointer position, not the last painted frame.
    flushMove()
    cleanup(false)

    const step = stepSashRelease({
      intended: lastIntended,
      painted: lastPaint,
      minSize: config.minSize,
      snapSize: config.snapSize,
      maxSize: config.maxSize,
      collapsedSize: config.collapsedSize,
      reducedMotion: prefersReducedMotion(),
      disableSnapToHide: config.disableSnapToHide
    })
    config.onRelease(step, lastPaint)
  }

  const onPointerEnd = (event: PointerEvent) => {
    if (config.pointerMeta && event.pointerId !== config.pointerMeta.pointerId) return
    commitRelease()
  }

  const onMouseEnd = () => commitRelease()

  if (config.kind === 'pointer') {
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerEnd)
    document.addEventListener('pointercancel', onPointerEnd)
  } else {
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseEnd)
    document.addEventListener('pointercancel', onPointerEnd)
  }

  return () => cleanup(true)
}

export interface SashReleaseHandlers {
  onHideNow: (size: number) => void
  onSettleHide: (from: number, targetSize: number) => void
  onSettleMin: (from: number, targetSize: number) => void
  onCommit: (size: number) => void
}

/** Routes a `stepSashRelease` result, folding `abort-now` and `commit` into one `onCommit(size)`. */
export function dispatchSashRelease(
  step: SashReleaseStep,
  lastPaint: number,
  handlers: SashReleaseHandlers
): void {
  switch (step.action) {
    case 'hide-now':
      handlers.onHideNow(step.size)
      return
    case 'settle-hide':
      handlers.onSettleHide(lastPaint, step.targetSize)
      return
    case 'settle-min':
      handlers.onSettleMin(lastPaint, step.targetSize)
      return
    case 'abort-now':
    case 'commit':
      handlers.onCommit(step.size)
      return
    default: {
      const _never: never = step
      return _never
    }
  }
}

export interface SashSettleParams {
  targetEl: HTMLElement | null
  cssVar: string
  from: number
  to: number
  onStart: () => void
  onComplete: () => void
}

/** Shared drag/settle/overshoot lifecycle for TOC and desktop Chat sashes. */
export function useSashMotion(setCssLocked: (locked: boolean) => void) {
  const [isOvershoot, setIsOvershoot] = useState(false)
  const overshootRef = useRef(false)
  const dragAbortRef = useRef<(() => void) | null>(null)
  const settleCancelRef = useRef<(() => void) | null>(null)
  const settleTokenReleaseRef = useRef<(() => void) | null>(null)

  const setOvershoot = useCallback((next: boolean) => {
    if (overshootRef.current === next) return
    overshootRef.current = next
    setIsOvershoot(next)
  }, [])

  const isDragging = useCallback(() => dragAbortRef.current !== null, [])

  const cancelSettle = useCallback(
    (onReset?: () => void) => {
      if (settleCancelRef.current) {
        settleCancelRef.current()
        settleCancelRef.current = null
      }
      if (settleTokenReleaseRef.current) {
        settleTokenReleaseRef.current()
        settleTokenReleaseRef.current = null
      }
      setCssLocked(false)
      onReset?.()
    },
    [setCssLocked]
  )

  const cancelMotion = useCallback(
    (onReset?: () => void) => {
      if (dragAbortRef.current) {
        const abort = dragAbortRef.current
        dragAbortRef.current = null
        abort()
      }
      cancelSettle()
      setOvershoot(false)
      onReset?.()
    },
    [cancelSettle, setOvershoot]
  )

  const startSettle = useCallback(
    ({ targetEl, cssVar, from, to, onStart, onComplete }: SashSettleParams) => {
      cancelSettle()
      setCssLocked(true)
      const releaseToken = transitionGate.beginDrag()
      settleTokenReleaseRef.current = releaseToken
      onStart()

      let completedSync = false
      const cancel = runCssVarTween({
        from,
        to,
        durationMs: prefersReducedMotion() ? 0 : MOTION_OVERLAY_IN_MS,
        onFrame: (value) => writeCssVar(targetEl, cssVar, value),
        onComplete: () => {
          completedSync = true
          settleCancelRef.current = null
          setCssLocked(false)
          if (settleTokenReleaseRef.current === releaseToken) {
            settleTokenReleaseRef.current = null
          }
          releaseToken()
          onComplete()
        }
      })
      if (!completedSync) {
        settleCancelRef.current = cancel
      }
    },
    [cancelSettle, setCssLocked]
  )

  const startDrag = useCallback(
    (config: SashDragConfig) => {
      if (dragAbortRef.current) return
      dragAbortRef.current = createSashDrag({
        ...config,
        onAbort: () => {
          dragAbortRef.current = null
          setCssLocked(false)
          setOvershoot(false)
          config.onAbort?.()
        },
        onRelease: (step, lastPaint) => {
          dragAbortRef.current = null
          setOvershoot(false)
          config.onRelease(step, lastPaint)
        }
      })
    },
    [setCssLocked, setOvershoot]
  )

  return {
    isOvershoot,
    setOvershoot,
    isDragging,
    startDrag,
    startSettle,
    cancelSettle,
    cancelMotion
  }
}

/** Stable Pointer Events + synthetic-mouse fallback handlers for a resize sash. */
export function useSashPointerHandlers(
  canStart: () => boolean,
  onStart: (
    clientX: number,
    clientY: number,
    kind: SashInputKind,
    pointerMeta?: SashPointerMeta
  ) => void
): {
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void
} {
  const canStartRef = useRef(canStart)
  canStartRef.current = canStart
  const onStartRef = useRef(onStart)
  onStartRef.current = onStart

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (!canStartRef.current()) return
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // synthetic pointer events may not support capture
    }
    onStartRef.current(event.clientX, event.clientY, 'pointer', {
      pointerId: event.pointerId,
      captureEl: event.currentTarget
    })
  }, [])

  const onMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if (!canStartRef.current()) return
    event.preventDefault()
    onStartRef.current(event.clientX, event.clientY, 'mouse')
  }, [])

  return { onPointerDown, onMouseDown }
}
