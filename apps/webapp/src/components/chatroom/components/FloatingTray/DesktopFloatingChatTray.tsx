import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useFloatingWindowsStore } from '@stores'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { FLOAT_CARD_DEFAULT_WIDTH, solveFloatingTraySlots } from '@utils/solveFloatingTraySlots'
import { memo, useEffect, useRef, useState } from 'react'

import { FloatingChatCard } from './FloatingChatCard'
import { FloatingChatsHub } from './FloatingChatsHub'
import { FloatingShadedBar } from './FloatingShadedBar'

function useIsCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(pointer: coarse)')
    const sync = () => setCoarse(mql.matches)
    sync()
    mql.addEventListener('change', sync)
    return () => mql.removeEventListener('change', sync)
  }, [])
  return coarse
}

/**
 * Exclusive bottom-anchored Floating Multi-Chatrooms Tray inside `.workspaceStage`.
 * Subscribes only to floating store slices & geometry so ProseMirror never reflows.
 */
export const DesktopFloatingChatTray = memo(function DesktopFloatingChatTray() {
  const dockedLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const editorW = useDesktopPadGeometry((g) => g.editorWidth)
  const tocW = useDesktopPadGeometry((g) => g.effectiveTocWidth)
  const tocIsRail = useDesktopPadGeometry((g) => g.effectiveTocIsRail)
  const floating = useFloatingWindowsStore((s) => s.floating)
  const activeWindowId = useFloatingWindowsStore((s) => s.activeWindowId)
  const isCoarse = useIsCoarsePointer()

  // Enforce hard viewport open cap (2 at >= 1280px, 1 at < 1280px) on resize.
  useEffect(() => {
    if (editorW <= 0 || floating.length === 0) return
    useFloatingWindowsStore.getState().clampOpenToViewport(editorW)
  }, [editorW, floating.length])

  const openRooms = floating.filter((w) => !w.shaded)
  const shadedRooms = floating.filter((w) => w.shaded)

  const slots = solveFloatingTraySlots({
    editorW,
    tocW,
    tocIsRail,
    dockedLayout,
    cardW: FLOAT_CARD_DEFAULT_WIDTH,
    shadedCount: shadedRooms.length,
    openCount: openRooms.length,
    pointer: isCoarse ? 'coarse' : 'fine'
  })

  const visible = slots.showFloating && floating.length > 0
  const visibleOpenRooms = openRooms.slice(0, slots.maxOpen)
  const inlineShadedRooms = shadedRooms.slice(0, slots.maxInlineShaded)
  const overflowRooms = shadedRooms.slice(slots.maxInlineShaded)
  const trayRef = useRef<HTMLDivElement>(null)

  // Suppress `.ha-chat-btn` for any section that has an open floating card OR whose
  // bounding box is geometrically occluded behind mounted floating cards or shaded bars.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const padMain = document.getElementById(PAD_MAIN_ID)

    const clearOcclusion = () => {
      document.querySelectorAll<HTMLElement>('.ha-chat-btn[data-float-occluded]').forEach((el) => {
        delete el.dataset.floatOccluded
      })
    }

    if (!visible) {
      clearOcclusion()
      return
    }

    const openHeadingIds = new Set(openRooms.map((w) => w.headingId))
    const syncOcclusion = () => {
      const trayEl = trayRef.current
      const occluderRects = trayEl
        ? Array.from(
            trayEl.querySelectorAll<HTMLElement>('[data-chat-window-id], [data-chat-shaded-bar]')
          ).map((el) => el.getBoundingClientRect())
        : []

      document.querySelectorAll<HTMLElement>('.ha-chat-btn').forEach((btn) => {
        const headingId = btn.dataset.headingId
        if (headingId && openHeadingIds.has(headingId)) {
          btn.dataset.floatOccluded = 'true'
          return
        }
        const r = btn.getBoundingClientRect()
        const occluded = occluderRects.some(
          (o) => r.right > o.left && r.left < o.right && r.bottom > o.top && r.top < o.bottom
        )
        if (occluded) btn.dataset.floatOccluded = 'true'
        else delete btn.dataset.floatOccluded
      })
    }

    const rafId = window.requestAnimationFrame(syncOcclusion)
    padMain?.addEventListener('scroll', syncOcclusion, { passive: true })
    window.addEventListener('resize', syncOcclusion, { passive: true })
    return () => {
      window.cancelAnimationFrame(rafId)
      padMain?.removeEventListener('scroll', syncOcclusion)
      window.removeEventListener('resize', syncOcclusion)
      clearOcclusion()
    }
  }, [visible, openRooms, inlineShadedRooms])

  return (
    <div
      ref={trayRef}
      role="region"
      aria-label="Floating chat windows"
      hidden={!visible}
      className="floating-chat-tray pointer-events-none absolute inset-0 z-[44] flex items-end justify-end gap-2 px-4 print:hidden">
      {visible && (
        <>
          {inlineShadedRooms.map((win) => (
            <FloatingShadedBar key={win.id} win={win} editorWidth={editorW} />
          ))}

          {visibleOpenRooms.map((win) => (
            <FloatingChatCard
              key={win.id}
              win={win}
              isFocused={win.id === activeWindowId}
              editorWidth={editorW}
            />
          ))}

          {(slots.showOverflowHub || slots.showLauncherHub) && (
            <FloatingChatsHub
              overflowRooms={overflowRooms}
              allRooms={floating}
              showOverflow={slots.showOverflowHub}
              editorWidth={editorW}
            />
          )}
        </>
      )}
    </div>
  )
})
