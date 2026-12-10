import { HEADING_ACTIONS_CLASSES } from '@components/TipTap/extensions/HeadingActions/types'
import { transactionRequiresTocRebuild } from '@components/toc/utils/headingTransaction'
import { useCoarsePointer } from '@hooks/useCoarsePointer'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { useChatWindowsStore, useStore } from '@stores'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { FLOAT_CARD_DEFAULT_WIDTH, solveFloatingTraySlots } from '@utils/solveFloatingTraySlots'
import { memo, useEffect, useMemo, useRef } from 'react'

import { FloatingChatCard } from './FloatingChatCard'
import { FloatingChatsHub } from './FloatingChatsHub'
import { FloatingShadedBar } from './FloatingShadedBar'

/**
 * Exclusive bottom-anchored Floating Multi-Chatrooms Tray inside `.workspaceStage`.
 * Subscribes only to floating store slices & geometry so ProseMirror never reflows.
 */
export const DesktopFloatingChatTray = memo(function DesktopFloatingChatTray() {
  const dockedLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const editorW = useDesktopPadGeometry((g) => g.editorWidth)
  const tocW = useDesktopPadGeometry((g) => g.effectiveTocWidth)
  const tocIsRail = useDesktopPadGeometry((g) => g.effectiveTocIsRail)
  const floating = useChatWindowsStore((s) => s.floating)
  const activeWindowId = useChatWindowsStore((s) => s.activeWindowId)
  const editor = useStore((s) => s.settings.editor.instance)
  const isCoarse = useCoarsePointer()

  // Enforce hard viewport open cap (2 at >= 1280px, 1 at < 1280px) on resize.
  useEffect(() => {
    if (editorW <= 0 || floating.length === 0) return
    useChatWindowsStore.getState().clampOpenToViewport(editorW)
  }, [editorW, floating.length])

  const openRooms = useMemo(() => floating.filter((w) => !w.shaded), [floating])
  const shadedRooms = useMemo(() => floating.filter((w) => w.shaded), [floating])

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
  const visibleOpenRooms = useMemo(
    () => openRooms.slice(0, slots.maxOpen),
    [openRooms, slots.maxOpen]
  )
  const inlineShadedRooms = useMemo(
    () => shadedRooms.slice(0, slots.maxInlineShaded),
    [shadedRooms, slots.maxInlineShaded]
  )
  const overflowRooms = useMemo(
    () => shadedRooms.slice(slots.maxInlineShaded),
    [shadedRooms, slots.maxInlineShaded]
  )
  const trayRef = useRef<HTMLDivElement>(null)

  // Suppress `.ha-chat-btn` for any section that has an open floating card OR whose
  // bounding box sits behind mounted floating cards or shaded bars.
  useEffect(() => {
    if (typeof document === 'undefined') return
    const padMain = document.getElementById(PAD_MAIN_ID)
    const btnSelector = `.${HEADING_ACTIONS_CLASSES.chatBtn}`

    const restoreButton = (el: HTMLElement) => {
      if (!el.dataset.floatOccluded) return
      delete el.dataset.floatOccluded
      if (el.dataset.prevTabIndex !== undefined) {
        el.tabIndex = Number(el.dataset.prevTabIndex)
        delete el.dataset.prevTabIndex
      }
      el.removeAttribute('aria-hidden')
    }

    const occludeButton = (el: HTMLElement) => {
      if (el.dataset.floatOccluded === 'true') return
      el.dataset.prevTabIndex = String(el.tabIndex)
      el.dataset.floatOccluded = 'true'
      el.tabIndex = -1
      el.setAttribute('aria-hidden', 'true')
    }

    const clearOcclusion = () => {
      document
        .querySelectorAll<HTMLElement>(`${btnSelector}[data-float-occluded]`)
        .forEach(restoreButton)
    }

    if (!visible) {
      clearOcclusion()
      return
    }

    const openHeadingIds = new Set(visibleOpenRooms.map((w) => w.headingId))
    const syncOcclusion = () => {
      const trayEl = trayRef.current
      const occluderRects = trayEl
        ? Array.from(
            trayEl.querySelectorAll<HTMLElement>('[data-chat-window-id], [data-chat-shaded-bar]')
          ).map((el) => el.getBoundingClientRect())
        : []

      // Pure read pass: compute occlusion before any DOM attribute mutations to avoid layout thrash.
      const decisions: Array<{ btn: HTMLElement; shouldOcclude: boolean }> = []
      document.querySelectorAll<HTMLElement>(btnSelector).forEach((btn) => {
        const headingId = btn.dataset.headingId
        if (headingId && openHeadingIds.has(headingId)) {
          decisions.push({ btn, shouldOcclude: true })
          return
        }
        const r = btn.getBoundingClientRect()
        const occluded = occluderRects.some(
          (o) => r.right > o.left && r.left < o.right && r.bottom > o.top && r.top < o.bottom
        )
        decisions.push({ btn, shouldOcclude: occluded })
      })

      for (const { btn, shouldOcclude } of decisions) {
        if (shouldOcclude) occludeButton(btn)
        else restoreButton(btn)
      }
    }

    let pendingRaf = 0
    const scheduleSyncOcclusion = () => {
      if (pendingRaf) return
      pendingRaf = window.requestAnimationFrame(() => {
        pendingRaf = 0
        syncOcclusion()
      })
    }

    const onTransaction = ({
      transaction
    }: {
      transaction: Parameters<typeof transactionRequiresTocRebuild>[0]
    }) => {
      if (transactionRequiresTocRebuild(transaction)) {
        scheduleSyncOcclusion()
      }
    }

    scheduleSyncOcclusion()
    padMain?.addEventListener('scroll', scheduleSyncOcclusion, { passive: true })
    window.addEventListener('resize', scheduleSyncOcclusion, { passive: true })
    if (editor && !editor.isDestroyed) {
      editor.on('transaction', onTransaction)
    }
    return () => {
      if (pendingRaf) window.cancelAnimationFrame(pendingRaf)
      padMain?.removeEventListener('scroll', scheduleSyncOcclusion)
      window.removeEventListener('resize', scheduleSyncOcclusion)
      if (editor && !editor.isDestroyed) {
        editor.off('transaction', onTransaction)
      }
      clearOcclusion()
    }
  }, [editor, visible, visibleOpenRooms, inlineShadedRooms])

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
            <FloatingShadedBar key={win.id} win={win} />
          ))}

          {visibleOpenRooms.map((win) => (
            <FloatingChatCard key={win.id} win={win} isFocused={win.id === activeWindowId} />
          ))}

          {(slots.showOverflowHub || slots.showLauncherHub) && (
            <FloatingChatsHub
              overflowRooms={overflowRooms}
              allRooms={floating}
              showOverflow={slots.showOverflowHub}
            />
          )}
        </>
      )}
    </div>
  )
})
