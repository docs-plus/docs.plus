import { overlayRegistry } from '@services/overlayRegistry'
import { selectDocumentId, useStore } from '@stores'
import { prefersReducedMotion } from '@utils/motion'
import {
  PAD_CHAT_REGION_ID,
  persistTocWidth,
  readPersistedDesktopChatDock,
  readPersistedDesktopChatHeight,
  readPersistedDesktopChatWidth,
  readPersistedTocWidth,
  TOC_MIN_WIDTH,
  TOC_RAIL_WIDTH,
  TOC_SNAP_WIDTH
} from '@utils/resolveDesktopPadGeometry'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'

import {
  dispatchSashRelease,
  type SashInputKind,
  type SashPointerMeta,
  useSashMotion,
  useSashPointerHandlers
} from './sashEngine'
import {
  applyRaw,
  deriveState,
  type DesktopPadShellRefs,
  getActiveEditorRowEl,
  getRawGeometry,
  type RawGeometryInputs,
  type ResizeHandleSashProps,
  setActiveEditorRowEl,
  setTocCssLocked,
  syncCssVars,
  transitionGate,
  useDesktopPadGeometry,
  writeCssVar
} from './store'

export function useDesktopPadShell(refs: DesktopPadShellRefs): {
  isFullChat: boolean
  effectiveTocIsRail: boolean
  effectiveTocWidth: number
  isTocResizing: boolean
  isTocSettlingToRail: boolean
  isTocContentHidden: boolean
  tocSashProps: ResizeHandleSashProps
  openWideToc: () => void
} {
  const { editorRowRef, tocRef, padPaneRef, toolbarsRef } = refs
  const { isFullChat, effectiveTocIsRail, effectiveTocWidth, tocMaxWidth, isTocResizing, tocMode } =
    useDesktopPadGeometry(
      useShallow((g) => ({
        isFullChat: g.effectiveLayout === 'full',
        effectiveTocIsRail: g.effectiveTocIsRail,
        effectiveTocWidth: g.effectiveTocWidth,
        tocMaxWidth: g.tocMaxWidth,
        isTocResizing: g.activeDrag === 'toc',
        tocMode: g.tocMode
      }))
    )
  const documentId = useStore(selectDocumentId)
  const focusTimerRef = useRef<number | null>(null)
  const prevDocumentIdRef = useRef(documentId)

  const {
    isOvershoot: isTocOvershoot,
    setOvershoot: setTocOvershoot,
    isDragging,
    startDrag,
    startSettle,
    cancelSettle,
    cancelMotion
  } = useSashMotion(setTocCssLocked)

  const clearFocusTimer = useCallback(() => {
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current)
      focusTimerRef.current = null
    }
  }, [])

  const focusWideToc = useCallback(() => {
    clearFocusTimer()
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null
      const next = tocRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')
      next?.focus({ preventScroll: true })
    }, 0)
  }, [clearFocusTimer, tocRef])

  const cancelAllTocMotion = useCallback(() => {
    cancelMotion(() => {
      const currentRaw = getRawGeometry()
      if (
        currentRaw.tocMode === 'drag' ||
        currentRaw.tocMode === 'settle-to-rail' ||
        currentRaw.tocMode === 'settle-to-wide'
      ) {
        applyRaw({
          tocMode: 'wide',
          activeDrag: currentRaw.activeDrag === 'toc' ? 'none' : currentRaw.activeDrag
        })
      } else {
        syncCssVars(useDesktopPadGeometry.getState())
      }
    })
  }, [cancelMotion])

  // Atomic SSR-safe hydration + single `.editor` ResizeObserver + single `window.resize` listener.
  useLayoutEffect(() => {
    const editorRow = editorRowRef.current
    if (!editorRow) return

    setActiveEditorRowEl(editorRow)
    const persistedDock = readPersistedDesktopChatDock()
    const measuredWidth = Math.round(editorRow.getBoundingClientRect().width)
    const measuredHeight = window.innerHeight

    let lastEditorWidth = measuredWidth
    let lastViewportHeight = measuredHeight

    const hydratedPatch: Partial<RawGeometryInputs> = {
      editorWidth: measuredWidth,
      viewportHeight: measuredHeight,
      tocLastWideWidth: readPersistedTocWidth(),
      preferredDock: persistedDock,
      chatStoredHeight: readPersistedDesktopChatHeight(),
      chatStoredWidth: readPersistedDesktopChatWidth(),
      // Preserve an already-chosen active session layout (e.g. 'full') when hydrating.
      ...(getRawGeometry().chatOpen ? {} : { desktopLayout: persistedDock })
    }

    applyRaw(hydratedPatch)

    let resizeRaf: number | null = null
    const flushViewportMetrics = () => {
      resizeRaf = null
      const nextWidth = Math.round(editorRow.getBoundingClientRect().width)
      const nextHeight = window.innerHeight
      if (nextWidth === lastEditorWidth && nextHeight === lastViewportHeight) return
      const patch: Partial<RawGeometryInputs> = {}
      if (nextWidth > 0 && nextWidth !== lastEditorWidth) {
        lastEditorWidth = nextWidth
        patch.editorWidth = nextWidth
      }
      if (nextHeight > 0 && nextHeight !== lastViewportHeight) {
        lastViewportHeight = nextHeight
        patch.viewportHeight = nextHeight
      }
      if (patch.editorWidth !== undefined || patch.viewportHeight !== undefined) {
        applyRaw(patch)
      }
    }

    const scheduleMetrics = () => {
      if (resizeRaf !== null) return
      resizeRaf = window.requestAnimationFrame(flushViewportMetrics)
    }

    const observer = new ResizeObserver(scheduleMetrics)
    observer.observe(editorRow)
    window.addEventListener('resize', scheduleMetrics)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', scheduleMetrics)
      if (resizeRaf !== null) {
        window.cancelAnimationFrame(resizeRaf)
        resizeRaf = null
      }
      if (getActiveEditorRowEl() === editorRow) {
        setActiveEditorRowEl(null)
      }
    }
  }, [editorRowRef])

  // Reset session TOC mode to `'wide'` when switching documents (keeps persisted width).
  useEffect(() => {
    if (prevDocumentIdRef.current === documentId) return
    prevDocumentIdRef.current = documentId
    cancelAllTocMotion()
    const currentRaw = getRawGeometry()
    applyRaw({
      tocMode: 'wide',
      activeDrag: currentRaw.activeDrag === 'toc' ? 'none' : currentRaw.activeDrag
    })
  }, [cancelAllTocMotion, documentId])

  // Imperatively cancel any in-flight TOC drag or settle when chat layout changes without
  // re-rendering `DesktopEditor` on `closed <-> bottom <-> right` transitions.
  useLayoutEffect(() => {
    let prevLayout = useDesktopPadGeometry.getState().effectiveLayout
    return useDesktopPadGeometry.subscribe((state) => {
      if (state.effectiveLayout === prevLayout) return
      prevLayout = state.effectiveLayout
      cancelAllTocMotion()
    })
  }, [cancelAllTocMotion])

  // Move focus out of `#padPane` / `.toolbars` BEFORE marking `#padPane` inert, hidden & aria-hidden,
  // so Chromium never rejects `aria-hidden` or drops focus on a focused descendant.
  useLayoutEffect(() => {
    const padPane = padPaneRef.current
    const toolbars = toolbarsRef.current
    if (!padPane) return

    if (isFullChat) {
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        (padPane.contains(active) || toolbars?.contains(active))
      ) {
        const composer = document.querySelector<HTMLElement>(
          `#${PAD_CHAT_REGION_ID} [data-chatroom-editor] .ProseMirror[contenteditable="true"]`
        )
        const chatRegion = document.getElementById(PAD_CHAT_REGION_ID)
        if (composer) composer.focus({ preventScroll: true })
        else if (chatRegion) chatRegion.focus({ preventScroll: true })
        else active.blur()
      }
      padPane.inert = true
      padPane.hidden = true
      padPane.setAttribute('aria-hidden', 'true')
    } else {
      padPane.inert = false
      padPane.hidden = false
      padPane.removeAttribute('aria-hidden')
    }
  }, [isFullChat, padPaneRef, toolbarsRef])

  useEffect(() => {
    return () => {
      cancelAllTocMotion()
      clearFocusTimer()
    }
  }, [cancelAllTocMotion, clearFocusTimer])

  const startTocSettle = useCallback(
    (
      from: number,
      to: number,
      mode: 'settle-to-rail' | 'settle-to-wide',
      onComplete: () => void
    ) => {
      startSettle({
        targetEl: editorRowRef.current ?? getActiveEditorRowEl(),
        cssVar: '--toc-width',
        from,
        to,
        onStart: () => applyRaw({ tocMode: mode, activeDrag: 'none' }),
        onComplete
      })
    },
    [editorRowRef, startSettle]
  )

  const commitTocWidth = useCallback((size: number) => {
    persistTocWidth(size)
    applyRaw({ tocMode: 'wide', tocLastWideWidth: size, activeDrag: 'none' })
  }, [])

  const beginTocDrag = useCallback(
    (
      startClientX: number,
      _startClientY: number,
      kind: SashInputKind,
      pointerMeta?: SashPointerMeta
    ) => {
      if (isDragging()) return
      cancelSettle()

      const current = useDesktopPadGeometry.getState()
      const disableSnapToHide = current.effectiveLayout === 'full'
      const startSize = tocRef.current?.offsetWidth ?? current.effectiveTocWidth
      const dragMax = Math.max(TOC_MIN_WIDTH, current.tocMaxWidth)
      const targetEl = editorRowRef.current ?? getActiveEditorRowEl()

      setTocCssLocked(true)
      setTocOvershoot(false)
      applyRaw({ tocMode: 'drag', activeDrag: 'toc' })
      writeCssVar(targetEl, '--toc-width', startSize)

      startDrag({
        axis: 'x',
        sign: 1,
        cursor: 'col-resize',
        startClientCoord: startClientX,
        startSize,
        minSize: TOC_MIN_WIDTH,
        snapSize: TOC_SNAP_WIDTH,
        maxSize: dragMax,
        collapsedSize: TOC_RAIL_WIDTH,
        disableSnapToHide,
        dismissPassiveOverlays: true,
        kind,
        pointerMeta,
        onPaint: (painted, intended) => {
          writeCssVar(targetEl, '--toc-width', painted)
          setTocOvershoot(!disableSnapToHide && intended < TOC_MIN_WIDTH)
        },
        onAbort: () => {
          const currentRaw = getRawGeometry()
          applyRaw({
            tocMode: 'wide',
            activeDrag: currentRaw.activeDrag === 'toc' ? 'none' : currentRaw.activeDrag
          })
        },
        onRelease: (step, lastPaint) => {
          const commitRail = () =>
            applyRaw({ tocMode: 'rail', tocPinnedWideInTightBand: false, activeDrag: 'none' })
          dispatchSashRelease(step, lastPaint, {
            onHideNow: () => {
              setTocCssLocked(false)
              commitRail()
            },
            onSettleHide: (from, targetSize) =>
              startTocSettle(from, targetSize, 'settle-to-rail', commitRail),
            onSettleMin: (from, targetSize) =>
              startTocSettle(from, targetSize, 'settle-to-wide', () => commitTocWidth(targetSize)),
            onCommit: (size) => {
              setTocCssLocked(false)
              commitTocWidth(size)
            }
          })
        }
      })
    },
    [
      cancelSettle,
      commitTocWidth,
      editorRowRef,
      isDragging,
      setTocOvershoot,
      startDrag,
      startTocSettle,
      tocRef
    ]
  )

  const { onPointerDown: handleTocPointerDown, onMouseDown: handleTocMouseDown } =
    useSashPointerHandlers(() => !isDragging(), beginTocDrag)

  const resizeTocByKeyboard = useCallback(
    (nextWidth: number) => {
      cancelSettle()
      const maxWidth = Math.max(TOC_MIN_WIDTH, useDesktopPadGeometry.getState().tocMaxWidth)
      const clamped = Math.round(Math.min(maxWidth, Math.max(TOC_MIN_WIDTH, nextWidth)))
      transitionGate.pulse()
      overlayRegistry.dismissLayer('passive')
      commitTocWidth(clamped)
    },
    [cancelSettle, commitTocWidth]
  )

  const openWideToc = useCallback(() => {
    if (useDesktopPadGeometry.getState().autoCollapsedTocToRail) {
      applyRaw({ tocPinnedWideInTightBand: true, tocMode: 'wide' })
      focusWideToc()
      return
    }

    const previewWide = deriveState({ ...getRawGeometry(), tocMode: 'wide' }).effectiveTocWidth

    if (prefersReducedMotion()) {
      applyRaw({ tocMode: 'wide' })
      focusWideToc()
      return
    }

    startTocSettle(TOC_RAIL_WIDTH, previewWide, 'settle-to-wide', () => {
      applyRaw({ tocMode: 'wide' })
      focusWideToc()
    })
  }, [focusWideToc, startTocSettle])

  const isTocSettlingToRail = tocMode === 'settle-to-rail'
  const isTocContentHidden =
    tocMode === 'settle-to-rail' || tocMode === 'settle-to-wide' || isTocOvershoot

  const tocSashProps = useMemo<ResizeHandleSashProps>(
    () => ({
      orientation: 'vertical',
      valueNow: effectiveTocWidth,
      valueMin: TOC_MIN_WIDTH,
      valueMax: tocMaxWidth,
      isResizing: isTocResizing,
      onPointerDown: handleTocPointerDown,
      onMouseDown: handleTocMouseDown,
      onValueChange: resizeTocByKeyboard
    }),
    [
      effectiveTocWidth,
      handleTocMouseDown,
      handleTocPointerDown,
      isTocResizing,
      resizeTocByKeyboard,
      tocMaxWidth
    ]
  )

  return {
    isFullChat,
    effectiveTocIsRail,
    effectiveTocWidth,
    isTocResizing,
    isTocSettlingToRail,
    isTocContentHidden,
    tocSashProps,
    openWideToc
  }
}
