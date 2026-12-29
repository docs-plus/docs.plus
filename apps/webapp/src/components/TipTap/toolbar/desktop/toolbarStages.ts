import { type RefObject, useLayoutEffect, useRef, useState } from 'react'

/** 0 shows every tool. Each later stage folds one more group into More. */
export type ToolbarStage = 0 | 1 | 2 | 3 | 4

// Least toolbar-row width in px for stages 0 to 3: signed in, with Menus, QR, caret in a table.
// SKELETON_FOLD repeats them: Tailwind reads only literal class names.
// Baseline [1196, 1092, 948, 820] + Menus (82+4+2 = +88, folds to 32+4+2 = +38 at stage 2)
// - icon-only mode trigger (79->48 = -31 at stages 0-1; 52->48 = -4 at stages 2-3), rounded up.
const STAGE_MIN_WIDTH = [1256, 1152, 984, 856] as const

/** Skeleton classes by stage. The bones' `@container/toolbar` parent is as wide as the row. */
export const SKELETON_FOLD = {
  1: { hidden: '@max-[1256px]/toolbar:hidden', shown: 'hidden @max-[1256px]/toolbar:block' },
  2: { hidden: '@max-[1152px]/toolbar:hidden', menus: '@max-[1152px]/toolbar:w-8' },
  3: { hidden: '@max-[984px]/toolbar:hidden', blockStyle: '@max-[984px]/toolbar:w-32' },
  4: { hidden: '@max-[856px]/toolbar:hidden' }
} as const

function toolbarStageForWidth(width: number): ToolbarStage {
  const stage = STAGE_MIN_WIDTH.findIndex((min) => width >= min)
  return (stage === -1 ? STAGE_MIN_WIDTH.length : stage) as ToolbarStage
}

/** Follows the row, not the window, because a docked panel can narrow the row. */
export function useToolbarStage(rowRef: RefObject<HTMLElement | null>): ToolbarStage {
  const [stage, setStage] = useState<ToolbarStage>(0)
  const focusedRef = useRef<Element | null>(null)

  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    const sync = () => {
      const width = row.offsetWidth
      // A hidden bar (Full Chat) has no width; keep the stage it had.
      if (!width) return
      focusedRef.current = document.activeElement
      setStage(toolbarStageForWidth(width))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(row)
    return () => observer.disconnect()
  }, [rowRef])

  // A focused control that folds would drop focus on <body>. One frame later, so a
  // closing menu's own focus return cannot win.
  useLayoutEffect(() => {
    const focused = focusedRef.current
    focusedRef.current = null
    if (!focused || focused === document.body) return
    if (focused.isConnected && !focused.closest('[hidden]')) return
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current
      const next =
        row?.querySelector<HTMLButtonElement>('[data-testid="toolbar-more"]') ??
        row?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      next?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [rowRef, stage])

  return stage
}
