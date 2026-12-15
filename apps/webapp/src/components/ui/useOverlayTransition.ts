import { type FloatingContext, useTransitionStyles } from '@floating-ui/react'
import {
  MOTION_EASE_SPRING,
  MOTION_OVERLAY_OUT_MS,
  MOTION_POPOVER_IN_MS,
  prefersReducedMotion
} from '@utils/motion'

const ORIGIN_BY_SIDE: Record<string, string> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left'
}

const INITIAL_TRANSFORM_BY_SIDE: Record<string, string> = {
  bottom: 'translateY(-4px) scale(0.98)',
  top: 'translateY(4px) scale(0.98)',
  left: 'translateX(4px) scale(0.98)',
  right: 'translateX(-4px) scale(0.98)'
}

type OverlayTransitionOptions = {
  /** Tooltips pass false — opacity only, never scale or travel. */
  scale?: boolean
  openMs?: number
  /** 0 = instant dismissal (context menus). */
  closeMs?: number
}

/**
 * Overlay-tier motion (#623, ruling 2026-12-15): placement-aware 4px travel +
 * scale 0.98→1 with `--motion-ease-spring` over 160ms; exit opacity-only fade.
 * Inline styles beat any CSS prefers-reduced-motion rule, so the gate must live
 * here, not in stylesheets. Hosts using scale must position with `transform: false`
 * on useFloating, and never wrap `.ProseMirror`.
 */
export const useOverlayTransition = (
  context: FloatingContext,
  {
    scale = true,
    openMs = MOTION_POPOVER_IN_MS,
    closeMs = MOTION_OVERLAY_OUT_MS
  }: OverlayTransitionOptions = {}
) => {
  const reduced = prefersReducedMotion()
  const animateTransform = scale && !reduced

  return useTransitionStyles(context, {
    duration: reduced ? 0 : { open: openMs, close: closeMs },
    initial: ({ side }) =>
      animateTransform
        ? { opacity: 0, transform: INITIAL_TRANSFORM_BY_SIDE[side] ?? 'scale(0.98)' }
        : { opacity: 0 },
    close: { opacity: 0, transitionTimingFunction: 'ease-in' },
    common: ({ side }) => ({
      transitionTimingFunction: animateTransform ? MOTION_EASE_SPRING : 'ease-out',
      ...(animateTransform ? { transformOrigin: ORIGIN_BY_SIDE[side] } : {})
    })
  })
}
