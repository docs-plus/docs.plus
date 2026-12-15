// JS mirror of the :root motion tokens in styles/_entry.scss — update both together.
export const MOTION_OVERLAY_IN_MS = 120
export const MOTION_POPOVER_IN_MS = 160
export const MOTION_OVERLAY_OUT_MS = 80
export const MOTION_PANEL_MS = 220
export const MOTION_DIALOG_IN_MS = 180
export const MOTION_DIALOG_OUT_MS = 150
export const MOTION_EASE_SPRING = 'cubic-bezier(0.16, 1, 0.3, 1)'
export const MOTION_EASE_SPRING_TUPLE = [0.16, 1, 0.3, 1] as const
/** Hold a closing surface so daisyUI `swap` can finish (panel × 2). */
export const COPY_FADE_HOLD_MS = MOTION_PANEL_MS * 2

// framer-motion tween for in-page panels (ComposerEmojiPanel outer-height pattern).
export const PANEL_TWEEN = { duration: MOTION_PANEL_MS / 1000, ease: 'easeOut' } as const

/**
 * Inline styles from useTransitionStyles/framer-motion beat any CSS
 * prefers-reduced-motion rule — JS-driven motion must gate here.
 */
export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
