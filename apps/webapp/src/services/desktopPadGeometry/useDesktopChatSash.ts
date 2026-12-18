import { overlayRegistry } from '@services/overlayRegistry'
import {
  CHAT_MIN_HEIGHT,
  CHAT_MIN_WIDTH,
  CHAT_SNAP_HEIGHT,
  CHAT_SNAP_WIDTH,
  persistDesktopChatHeight,
  persistDesktopChatWidth
} from '@utils/resolveDesktopPadGeometry'
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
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
  type EffectiveDesktopChatLayout,
  getActiveEditorRowEl,
  getRawGeometry,
  isChatActiveDrag,
  type ResizeHandleSashProps,
  setChatCssLocked,
  syncCssVars,
  transitionGate,
  useDesktopPadGeometry,
  writeCssVar
} from './store'

function commitChatSize(isRight: boolean, size: number): void {
  if (isRight) {
    persistDesktopChatWidth(size)
    applyRaw({ chatStoredWidth: size, activeDrag: 'none', isSettlingChat: false })
  } else {
    persistDesktopChatHeight(size)
    applyRaw({ chatStoredHeight: size, activeDrag: 'none', isSettlingChat: false })
  }
}

export function useDesktopChatSash(options: { onSnapClose: () => void }): {
  containerRef: RefObject<HTMLDivElement | null>
  layout: EffectiveDesktopChatLayout
  isResizing: boolean
  isSettling: boolean
  isContentHidden: boolean
  sashProps: ResizeHandleSashProps | null
} {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const onSnapCloseRef = useRef(options.onSnapClose)
  onSnapCloseRef.current = options.onSnapClose

  const {
    layout,
    effectiveChatHeight,
    effectiveChatWidth,
    chatMaxHeight,
    chatMaxWidth,
    isResizing,
    isSettling
  } = useDesktopPadGeometry(
    useShallow((g) => ({
      layout: g.effectiveLayout,
      effectiveChatHeight: g.effectiveChatHeight,
      effectiveChatWidth: g.effectiveChatWidth,
      chatMaxHeight: g.chatMaxHeight,
      chatMaxWidth: g.chatMaxWidth,
      isResizing: isChatActiveDrag(g.activeDrag),
      isSettling: g.isSettlingChat
    }))
  )

  const [isSettlingToClose, setIsSettlingToClose] = useState(false)
  const { isOvershoot, setOvershoot, isDragging, startDrag, startSettle, cancelMotion } =
    useSashMotion(setChatCssLocked)

  const cancelChatMotion = useCallback(() => {
    cancelMotion(() => {
      setIsSettlingToClose(false)
      const currentRaw = getRawGeometry()
      if (currentRaw.isSettlingChat || isChatActiveDrag(currentRaw.activeDrag)) {
        applyRaw({
          isSettlingChat: false,
          activeDrag: isChatActiveDrag(currentRaw.activeDrag) ? 'none' : currentRaw.activeDrag
        })
      }
    })
  }, [cancelMotion])

  // Cancel any live drag/settle across Bottom <-> Right <-> Full <-> Closed transitions.
  useLayoutEffect(() => {
    cancelChatMotion()
    syncCssVars(useDesktopPadGeometry.getState())
  }, [cancelChatMotion, layout])

  useEffect(() => cancelChatMotion, [cancelChatMotion])

  const completeSnapClose = useCallback(() => {
    onSnapCloseRef.current()
    // Fallback when a caller's `onSnapClose` doesn't call `syncChatOpen(false)`.
    const currentRaw = getRawGeometry()
    if (currentRaw.isSettlingChat || isChatActiveDrag(currentRaw.activeDrag)) {
      applyRaw({ isSettlingChat: false, activeDrag: 'none' })
    }
  }, [])

  const startChatSettle = useCallback(
    (params: {
      isRight: boolean
      from: number
      to: number
      toClose: boolean
      onComplete: () => void
    }) => {
      const { isRight, from, to, toClose, onComplete } = params
      startSettle({
        targetEl: getActiveEditorRowEl() ?? containerRef.current,
        cssVar: isRight ? '--chat-panel-width' : '--chat-panel-height',
        from,
        to,
        onStart: () => {
          setIsSettlingToClose(toClose)
          applyRaw({ isSettlingChat: true, activeDrag: 'none' })
        },
        onComplete: () => {
          setIsSettlingToClose(false)
          // Commit state atomically in caller's `onComplete` so CSS vars never bounce.
          onComplete()
        }
      })
    },
    [startSettle]
  )

  const beginChatDrag = useCallback(
    (
      startClientX: number,
      startClientY: number,
      kind: SashInputKind,
      pointerMeta?: SashPointerMeta
    ) => {
      const el = containerRef.current
      const current = useDesktopPadGeometry.getState()
      if (!el || isDragging() || current.isSettlingChat) return
      if (current.effectiveLayout !== 'bottom' && current.effectiveLayout !== 'right') return

      const isRight = current.effectiveLayout === 'right'
      const minSize = isRight ? CHAT_MIN_WIDTH : CHAT_MIN_HEIGHT
      const snapSize = isRight ? CHAT_SNAP_WIDTH : CHAT_SNAP_HEIGHT
      const maxSize = isRight
        ? Math.max(CHAT_MIN_WIDTH, current.chatMaxWidth)
        : Math.max(CHAT_MIN_HEIGHT, current.chatMaxHeight)
      const startSize = isRight ? el.offsetWidth : el.offsetHeight
      const cssVar = isRight ? '--chat-panel-width' : '--chat-panel-height'
      const targetEl = getActiveEditorRowEl() ?? el

      setChatCssLocked(true)
      setOvershoot(false)
      applyRaw({ activeDrag: isRight ? 'chat-right' : 'chat-bottom' })
      writeCssVar(targetEl, cssVar, startSize)

      startDrag({
        axis: isRight ? 'x' : 'y',
        sign: -1,
        cursor: isRight ? 'col-resize' : 'row-resize',
        startClientCoord: isRight ? startClientX : startClientY,
        startSize,
        minSize,
        snapSize,
        maxSize,
        collapsedSize: 0,
        disableSnapToHide: false,
        dismissPassiveOverlays: isRight,
        kind,
        pointerMeta,
        onPaint: (painted, intended) => {
          writeCssVar(targetEl, cssVar, painted)
          setOvershoot(intended < minSize)
        },
        onAbort: () => {
          const currentRaw = getRawGeometry()
          applyRaw({
            activeDrag: isChatActiveDrag(currentRaw.activeDrag) ? 'none' : currentRaw.activeDrag
          })
        },
        onRelease: (step, lastPaint) => {
          dispatchSashRelease(step, lastPaint, {
            onHideNow: () => {
              setChatCssLocked(false)
              completeSnapClose()
            },
            onSettleHide: (from) =>
              startChatSettle({
                isRight,
                from,
                to: 0,
                toClose: true,
                onComplete: completeSnapClose
              }),
            onSettleMin: (from, targetSize) =>
              startChatSettle({
                isRight,
                from,
                to: targetSize,
                toClose: false,
                onComplete: () => commitChatSize(isRight, targetSize)
              }),
            onCommit: (size) => {
              setChatCssLocked(false)
              commitChatSize(isRight, size)
            }
          })
        }
      })
    },
    [completeSnapClose, isDragging, setOvershoot, startChatSettle, startDrag]
  )

  const { onPointerDown: handlePointerDown, onMouseDown: handleMouseDown } = useSashPointerHandlers(
    () => !isDragging() && !useDesktopPadGeometry.getState().isSettlingChat,
    beginChatDrag
  )

  const resizeByKeyboard = useCallback((nextSize: number) => {
    const current = useDesktopPadGeometry.getState()
    if (current.isSettlingChat) return
    if (current.effectiveLayout !== 'bottom' && current.effectiveLayout !== 'right') return

    const isRight = current.effectiveLayout === 'right'
    const min = isRight ? CHAT_MIN_WIDTH : CHAT_MIN_HEIGHT
    const max = isRight ? current.chatMaxWidth : current.chatMaxHeight
    const clamped = Math.round(Math.min(max, Math.max(min, nextSize)))

    transitionGate.pulse()
    if (isRight) overlayRegistry.dismissLayer('passive')
    commitChatSize(isRight, clamped)
  }, [])

  const isContentHidden = isSettlingToClose || isOvershoot

  const sashProps = useMemo<ResizeHandleSashProps | null>(() => {
    if (layout === 'bottom') {
      return {
        orientation: 'horizontal',
        valueNow: effectiveChatHeight,
        valueMin: CHAT_MIN_HEIGHT,
        valueMax: chatMaxHeight,
        isResizing,
        onPointerDown: handlePointerDown,
        onMouseDown: handleMouseDown,
        onValueChange: resizeByKeyboard
      }
    }
    if (layout === 'right') {
      return {
        orientation: 'vertical',
        edge: 'left',
        invertArrows: true,
        valueNow: effectiveChatWidth,
        valueMin: CHAT_MIN_WIDTH,
        valueMax: chatMaxWidth,
        isResizing,
        onPointerDown: handlePointerDown,
        onMouseDown: handleMouseDown,
        onValueChange: resizeByKeyboard
      }
    }
    return null
  }, [
    chatMaxHeight,
    chatMaxWidth,
    effectiveChatHeight,
    effectiveChatWidth,
    handleMouseDown,
    handlePointerDown,
    isResizing,
    layout,
    resizeByKeyboard
  ])

  return {
    containerRef,
    layout,
    isResizing,
    isSettling,
    isContentHidden,
    sashProps
  }
}
